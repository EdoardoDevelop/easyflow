import { Fragment, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import {
  AlertCircle,
  AlertTriangle,
  ArrowDownUp,
  Bookmark,
  CalendarCheck,
  CalendarClock,
  CalendarDays,
  CalendarX,
  CheckCircle2,
  ChevronRight,
  CircleDot,
  Columns3,
  FolderKanban,
  Hourglass,
  ListChecks,
  Plus,
  Rows3,
  Search,
  Shapes,
  SlidersHorizontal,
  UserRound,
  UserX,
  X,
  type LucideIcon,
} from "lucide-react";
import { CompleteCheck } from "../components/CompleteCheck";
import { QuickAdd } from "../components/QuickAdd";
import {
  Avatar,
  Button,
  Card,
  CategoryBadge,
  Empty,
  FilterSelect,
  Loading,
  Modal,
  PageHeader,
  Pill,
  PriorityBadge,
  StatusBadge,
  Tabs,
  cx,
} from "../components/ui";
import { ContextLine, DueDate, RepeatMark } from "../components/WorkRefs";
import { CategoryCell, CustomerCell, DueCell, OwnerCell, PriorityCell, ProjectCell, StatusCell, TitleCell } from "../components/InlineEdit";
import { createProjectFor } from "../lib/newProject";
import { toast } from "../components/toast";
import { askText } from "../components/confirm";
import { useDialogs } from "../components/dialogs";
import { api, type Priority, type Status, type WorkItem } from "../lib/api";
import type { SavedView } from "../lib/local/replica";
import { fmtHours, todayISO } from "../lib/dates";
import { useItems, useLookups, useCategories, useMe, useSavedViews } from "../lib/hooks";
import { changeItems, type ItemPatch } from "../lib/undo";
import { ACTIVE_STATUSES, PRIORITIES, PRIORITY_LABEL, PRIORITY_RANK, STATUSES, STATUS_LABEL, itemCode, involves } from "../lib/labels";
import {
  KANBAN_DONE_DAYS,
  KANBAN_GROUPS,
  LIST_GROUPS,
  kanbanColumns,
  listSections,
  parseKanbanGroup,
  parseListGroup,
  type KanbanColumn,
  type KanbanGroup,
  type ListSection,
} from "../lib/kanban";
import { dueKey, isOverdue } from "../lib/workload";
import { useSticky } from "../lib/sticky";
import { ExpandAllButton, ExpandButton, ItemPreview, useExpanded } from "../components/ItemPreview";

/** Pulsante di vista rapida: simbolo, colore e (per le viste predefinite) quanti lavori attivi trova. */
type QuickView = { label: string; qs: string; icon: LucideIcon; tone: keyof typeof QUICK_TONE; n?: number; saved?: boolean };
const QUICK_TONE = {
  violet: { fg: "text-violet", on: "bg-violet-bg text-violet-text" },
  red: { fg: "text-danger", on: "bg-danger-bg text-danger-text" },
  amber: { fg: "text-warning", on: "bg-warning-bg text-warning-text" },
  slate: { fg: "text-muted", on: "bg-info-bg text-info-text" },
  blue: { fg: "text-primary", on: "bg-primary-container text-on-primary-container" },
};

const DUE_SECTION: Record<NonNullable<ListSection["due"]>, { icon: LucideIcon; cls: string }> = {
  late: { icon: AlertTriangle, cls: "bg-danger-bg text-danger-text" },
  today: { icon: CalendarCheck, cls: "bg-warning-bg text-warning-text" },
  week: { icon: CalendarDays, cls: "bg-primary-container text-on-primary-container" },
  later: { icon: CalendarClock, cls: "bg-info-bg text-info-text" },
  none: { icon: CalendarX, cls: "bg-subtle text-muted" },
  closed: { icon: CheckCircle2, cls: "bg-success-bg text-success-text" },
};

/** Titolo colorato di un gruppo della tabella (stato, priorità, scadenza o persona). */
function SectionLabel({ section: s }: { section: ListSection }) {
  const L = useLookups();
  if (s.status) return <StatusBadge s={s.status} />;
  if (s.priority) return <PriorityBadge p={s.priority} />;
  if (s.due) {
    const d = DUE_SECTION[s.due];
    return (
      <Pill className={d.cls}>
        <d.icon size={13} strokeWidth={2.2} />
        {s.title}
      </Pill>
    );
  }
  if (s.owner !== undefined)
    return (
      <span className="inline-flex items-center gap-2 text-body-sm font-semibold">
        {s.owner ? <Avatar user={L.user(s.owner)} size={22} /> : <UserX size={16} className="text-muted" />}
        {s.title}
      </span>
    );
  return <span className="text-body-sm font-semibold">{s.title}</span>;
}

/**
 * Viste salvate fino alla 0.5.5 solo su questo dispositivo: alla prima apertura passano nell'elenco personale, che
 * da allora è lo stesso su tutti i propri dispositivi.
 */
const OLD_VIEWS_KEY = "ef_views";
function takeOldViews(): SavedView[] {
  try {
    const v = JSON.parse(localStorage.getItem(OLD_VIEWS_KEY) ?? "[]");
    localStorage.removeItem(OLD_VIEWS_KEY);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export function AllWork() {
  const cats = useCategories();
  const L = useLookups();
  const me = useMe().data!;
  const { openWorkItem } = useDialogs();
  const [sp, setSp] = useSearchParams();
  const views = useSavedViews().data ?? [];
  const storeViews = (next: SavedView[]) => api.put<SavedView[]>("/views", next);
  // Una volta sola: le viste vecchie di questo dispositivo si aggiungono a quelle personali.
  useEffect(() => {
    const old = takeOldViews().filter((o) => o?.name && !views.some((v) => v.name.toLowerCase() === String(o.name).toLowerCase()));
    if (old.length) storeViews([...views, ...old.map((o) => ({ name: String(o.name), qs: String(o.qs ?? "") }))]).catch(() => undefined);
  }, []);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const view = sp.get("vista") === "kanban" ? "kanban" : "tabella";
  const group = parseKanbanGroup(sp.get("raggruppa"));
  const listGroup = parseListGroup(sp.get("raggruppa"));
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const status = sp.get("stato") ?? "active";
  const cat = sp.get("categoria") ?? "all";
  const owner = sp.get("responsabile") ?? "all";
  const project = sp.get("progetto") ?? "all";
  const q = sp.get("q") ?? "";
  const overdueOnly = sp.get("scaduti") === "1";
  const stuckOnly = sp.get("fermi") === "1";
  const urgentOnly = sp.get("priorita") === "urgent";
  const exp = useExpanded("lavori");
  const [sort, setSort] = useSticky<"due" | "priority" | "id">("lavori-ordine", "due");

  const needAll = view === "kanban" || !["active", ...ACTIVE_STATUSES].includes(status);
  const itemsQ = useItems(needAll ? "all" : "active");

  const set = (k: string, v: string) => {
    const n = new URLSearchParams(sp);
    if (!v || v === "all" || (k === "stato" && v === "active")) n.delete(k);
    else n.set(k, v);
    setSp(n, { replace: true });
  };

  const today = todayISO();
  const needle = q.trim().toLowerCase();
  const filtered = (itemsQ.data ?? [])
    .filter((i) => {
      if (view === "kanban") return true;
      if (status === "active") return ACTIVE_STATUSES.includes(i.status);
      return status === "all" || i.status === status;
    })
    .filter((i) => cat === "all" || i.category === cat)
    .filter((i) => owner === "all" || (owner === "none" ? !i.owner_id : involves(i, Number(owner))))
    .filter((i) => project === "all" || (project === "none" ? !i.project_id : i.project_id === Number(project)))
    .filter((i) => !overdueOnly || isOverdue(i, today))
    .filter((i) => !stuckOnly || i.status === "blocked" || i.status === "waiting")
    .filter((i) => !urgentOnly || i.priority === "urgent")
    .filter(
      (i) =>
        !needle ||
        i.title.toLowerCase().includes(needle) ||
        itemCode(i.id).toLowerCase().includes(needle) ||
        i.description.toLowerCase().includes(needle) ||
        i.tags.some((t) => t.includes(needle)) ||
        (i.host ?? "").toLowerCase().includes(needle) ||
        (i.external_ref ?? "").toLowerCase().includes(needle) ||
        (L.project(i.project_id)?.name.toLowerCase().includes(needle) ?? false) ||
        (L.customer(i.customer_id)?.name.toLowerCase().includes(needle) ?? false),
    )
    .sort((a, b) => {
      if (sort === "priority") return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
      if (sort === "id") return b.id - a.id;
      return dueKey(a).localeCompare(dueKey(b));
    });

  const filtersOn =
    status !== "active" || cat !== "all" || owner !== "all" || project !== "all" || q || overdueOnly || stuckOnly || urgentOnly;

  // Selezione multipla: si tengono solo i lavori ancora visibili.
  useEffect(() => {
    setSelected((cur) => {
      const visible = new Set(filtered.map((i) => i.id));
      const next = new Set([...cur].filter((id) => visible.has(id)));
      return next.size === cur.size ? cur : next;
    });
  });
  const allSelected = filtered.length > 0 && filtered.every((i) => selected.has(i.id));
  const toggle = (id: number) =>
    setSelected((cur) => {
      const n = new Set(cur);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  // Selezione multipla: la stessa modifica a tutti i selezionati, salvata in un colpo solo e annullabile.
  const applyBulk = (body: ItemPatch, what: string) => {
    const chosen = (itemsQ.data ?? []).filter((w) => selected.has(w.id));
    void changeItems(chosen, body, what).then((ok) => ok && setSelected(new Set()));
  };

  // Viste rapide: filtri usati spesso, a un clic, ognuno con simbolo, colore e quanti lavori attivi trova.
  // Filtri attuali senza vista e raggruppamento: questi due restano quando si sceglie una vista rapida o si azzera.
  const onlyFilters = (qs: string) => {
    const n = new URLSearchParams(qs);
    n.delete("vista");
    n.delete("raggruppa");
    return n.toString();
  };
  const current = onlyFilters(sp.toString());
  const withLayout = (qs: string) => {
    const n = new URLSearchParams(qs);
    for (const k of ["vista", "raggruppa"]) {
      const v = sp.get(k);
      if (v) n.set(k, v);
    }
    return n;
  };
  const activeItems = (itemsQ.data ?? []).filter((i) => ACTIVE_STATUSES.includes(i.status));
  const quick: QuickView[] = [
    {
      label: "I miei",
      qs: `responsabile=${me.id}`,
      icon: UserRound,
      tone: "violet",
      n: activeItems.filter((i) => involves(i, me.id)).length,
    },
    {
      label: "Urgenti",
      qs: "priorita=urgent",
      icon: AlertCircle,
      tone: "red",
      n: activeItems.filter((i) => i.priority === "urgent").length,
    },
    { label: "Scaduti", qs: "scaduti=1", icon: AlertTriangle, tone: "red", n: activeItems.filter((i) => isOverdue(i, today)).length },
    {
      label: "Bloccati o in attesa",
      qs: "fermi=1",
      icon: Hourglass,
      tone: "amber",
      n: activeItems.filter((i) => i.status === "blocked" || i.status === "waiting").length,
    },
    { label: "Senza responsabile", qs: "responsabile=none", icon: UserX, tone: "slate", n: activeItems.filter((i) => !i.owner_id).length },
  ];
  const sections = view === "tabella" ? listSections(filtered, listGroup, L.users, today) : [];
  const toggleSection = (k: string) =>
    setCollapsed((cur) => {
      const n = new Set(cur);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  const saveView = async () => {
    const name = await askText({
      title: "Salva questa vista",
      message: "I filtri attuali diventano un pulsante in alto, su tutti i tuoi dispositivi.",
      placeholder: "es. Rete – urgenti",
      confirmLabel: "Salva",
    });
    if (!name) return;
    const clean = name.trim();
    try {
      await storeViews([...views.filter((v) => v.name.toLowerCase() !== clean.toLowerCase()), { name: clean, qs: current }]);
      toast(`Vista «${clean}» salvata`);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "error" });
    }
  };
  const removeView = (name: string) => {
    const before = views;
    storeViews(views.filter((v) => v.name !== name))
      .then(() =>
        toast(`Vista «${name}» eliminata`, {
          tone: "info",
          action: { label: "Annulla", onClick: () => void storeViews(before).catch(() => undefined) },
        }),
      )
      .catch((e) => toast(e instanceof Error ? e.message : String(e), { tone: "error" }));
  };

  // Telefono: in alto solo la ricerca e «Filtri», che apre viste rapide, filtri, raggruppamento e ordine in un pannello.
  const [filtersOpen, setFiltersOpen] = useState(false);
  // Sul computer in vista restano ricerca, stato e persona; il resto dietro «Altri filtri», aperto da solo se è in uso.
  const [moreFilters, setMoreFilters] = useState(false);
  const extrasInUse =
    cat !== "all" || project !== "all" || (view === "kanban" ? group : listGroup) !== "stato" || (view === "tabella" && sort !== "due");
  const activeFilters = [status !== "active", cat !== "all", owner !== "all", project !== "all", overdueOnly, stuckOnly, urgentOnly].filter(
    Boolean,
  ).length;
  const searchBox = (wide: boolean) => (
    <label className={cx("relative inline-flex", wide && "w-full")}>
      <Search size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted" aria-hidden />
      <input
        className={cx(
          "input-sm py-1.5",
          wide ? "w-full text-base" : "w-60",
          q && "border-primary/40 bg-primary-container text-on-primary-container",
        )}
        style={{ paddingLeft: 30 }}
        placeholder="Cerca titolo, cliente, host, tag…"
        aria-label="Filtra per testo"
        value={q}
        onChange={(e) => set("q", e.target.value)}
      />
    </label>
  );
  const quickViews = (
    <div className="flex flex-wrap items-center gap-1.5" aria-label="Viste rapide">
      {[...quick, ...views.map((v): QuickView => ({ label: v.name, qs: v.qs, saved: true, icon: Bookmark, tone: "blue" }))].map((v) => {
        const active = current === onlyFilters(v.qs);
        const Icon = v.icon;
        return (
          <span
            key={v.label}
            className={cx(
              "inline-flex items-center rounded-full border text-body-sm font-medium transition-colors",
              active
                ? cx(QUICK_TONE[v.tone].on, "border-current/30 shadow-sm")
                : "border-line bg-surface text-subtle-fg hover:border-line-strong",
            )}
          >
            <button
              className="inline-flex items-center gap-1.5 py-1 pr-3 pl-2.5"
              onClick={() => setSp(withLayout(active ? "" : onlyFilters(v.qs)), { replace: true })}
            >
              <Icon size={14} strokeWidth={2.2} className={active ? undefined : QUICK_TONE[v.tone].fg} aria-hidden />
              {v.label}
              {v.n !== undefined && (
                <span
                  className={cx(
                    "min-w-5 rounded-full px-1.5 text-center text-label-sm tabular-nums",
                    active ? "bg-surface/60" : v.n > 0 && v.tone === "red" ? "bg-danger-bg text-danger-text" : "bg-subtle text-muted",
                  )}
                >
                  {v.n}
                </span>
              )}
            </button>
            {v.saved && (
              <button
                onClick={() => removeView(v.label)}
                className="-ml-1 rounded-full p-1 pr-2 text-muted hover:text-danger"
                aria-label={`Elimina la vista ${v.label}`}
              >
                <X size={12} />
              </button>
            )}
          </span>
        );
      })}
      {filtersOn && !quick.some((v) => v.qs === current) && !views.some((v) => onlyFilters(v.qs) === current) && (
        <Button variant="ghost" size="sm" onClick={() => void saveView()}>
          <Bookmark size={14} /> Salva questa vista
        </Button>
      )}
    </div>
  );
  const filterRow = (withSearch: boolean) => {
    const extras = !withSearch || moreFilters || extrasInUse;
    return (
      <div className="flex flex-wrap items-center gap-2">
        {withSearch && searchBox(false)}
        {view === "tabella" && (
          <FilterSelect
            label="Stato"
            icon={CircleDot}
            active={status !== "active"}
            value={status}
            onChange={(v) => set("stato", v)}
            options={[
              { value: "active", label: "Attivi" },
              { value: "all", label: "Tutti" },
              ...STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] })),
            ]}
          />
        )}
        <FilterSelect
          label="Persona"
          icon={UserRound}
          active={owner !== "all"}
          value={owner}
          onChange={(v) => set("responsabile", v)}
          options={[
            { value: "all", label: "Tutti" },
            { value: "none", label: "Non assegnato" },
            ...L.users.map((u) => ({ value: String(u.id), label: u.name })),
          ]}
        />
        {extras ? (
          <>
            <FilterSelect
              label="Categoria"
              icon={Shapes}
              active={cat !== "all"}
              value={cat}
              onChange={(v) => set("categoria", v)}
              options={[{ value: "all", label: "Tutte" }, ...cats.filterOptions]}
            />
            <FilterSelect
              label="Progetto"
              icon={FolderKanban}
              active={project !== "all"}
              value={project}
              onChange={(v) => set("progetto", v)}
              options={[
                { value: "all", label: "Tutti" },
                { value: "none", label: "Nessun progetto" },
                ...L.projects.map((p) => ({ value: String(p.id), label: p.name })),
              ]}
            />
            {view === "kanban" ? (
              <FilterSelect
                label="Raggruppa per"
                icon={Columns3}
                value={group}
                onChange={(v) => set("raggruppa", v === "stato" ? "" : v)}
                options={KANBAN_GROUPS}
              />
            ) : (
              <FilterSelect
                label="Raggruppa per"
                icon={Rows3}
                value={listGroup}
                onChange={(v) => set("raggruppa", v === "stato" ? "" : v)}
                options={LIST_GROUPS}
              />
            )}
            {view === "tabella" && (
              <FilterSelect
                label="Ordina per"
                icon={ArrowDownUp}
                value={sort}
                onChange={setSort}
                options={[
                  { value: "due", label: "Scadenza" },
                  { value: "priority", label: "Priorità" },
                  { value: "id", label: "Più recenti" },
                ]}
              />
            )}
          </>
        ) : (
          <Button variant="ghost" size="sm" onClick={() => setMoreFilters(true)}>
            <SlidersHorizontal size={14} /> Altri filtri
          </Button>
        )}
        {filtersOn && (
          <Button variant="ghost" size="sm" onClick={() => setSp(withLayout(""), { replace: true })}>
            Azzera filtri
          </Button>
        )}
      </div>
    );
  };

  return (
    <>
      <PageHeader
        title="Lavori"
        count={`${filtered.length} lavori`}
        actions={
          <Tabs
            value={view}
            onChange={(v) => set("vista", v === "kanban" ? "kanban" : "")}
            options={[
              { value: "tabella", label: "Tabella" },
              { value: "kanban", label: "Kanban" },
            ]}
          />
        }
      />

      <div className="hidden md:block">
        <div className="mb-3">{quickViews}</div>
        <div className="mb-4">{filterRow(true)}</div>
      </div>
      <div className="mb-3 flex items-center gap-2 md:hidden">
        <div className="min-w-0 flex-1">{searchBox(true)}</div>
        <Button
          size="sm"
          className={cx("py-1.5", activeFilters > 0 && "border-primary/40 bg-primary-container text-on-primary-container")}
          onClick={() => setFiltersOpen(true)}
        >
          <SlidersHorizontal size={14} /> Filtri
          {activeFilters > 0 && (
            <span className="min-w-5 rounded-full bg-surface/70 px-1.5 text-center text-label-sm tabular-nums">{activeFilters}</span>
          )}
        </Button>
      </div>
      {filtersOpen && (
        <Modal
          title="Filtri"
          onClose={() => setFiltersOpen(false)}
          footer={
            <Button variant="primary" onClick={() => setFiltersOpen(false)}>
              Mostra {filtered.length} lavori
            </Button>
          }
        >
          <div className="space-y-4">
            {quickViews}
            {/* Nel pannello i filtri vanno a tutta larghezza, uno sotto l'altro. */}
            <div className="[&_label]:flex [&_label]:w-full [&_select]:flex-1">{filterRow(false)}</div>
          </div>
        </Modal>
      )}

      {itemsQ.isLoading ? (
        <Loading />
      ) : view === "kanban" ? (
        <Kanban
          items={filtered}
          group={group}
          onMove={(it, patch) => {
            const what =
              patch.status !== undefined
                ? STATUS_LABEL[patch.status].toLowerCase()
                : patch.priority !== undefined
                  ? `priorità ${PRIORITY_LABEL[patch.priority].toLowerCase()}`
                  : patch.owner_id
                    ? `responsabile ${L.user(patch.owner_id)?.name}`
                    : "senza responsabile";
            void changeItems([it], patch, what);
          }}
        />
      ) : (
        <Card>
          {filtered.length === 0 ? (
            filtersOn ? (
              <Empty
                icon={<Search size={32} />}
                title="Nessun lavoro con questi filtri"
                action={
                  <Button size="sm" onClick={() => setSp(withLayout(""), { replace: true })}>
                    Azzera filtri
                  </Button>
                }
              >
                Prova a togliere qualche filtro o a cercare un'altra parola.
              </Empty>
            ) : (
              <Empty
                icon={<ListChecks size={32} />}
                title="Ancora nessun lavoro"
                action={
                  <Button variant="primary" size="sm" onClick={() => openWorkItem()}>
                    <Plus size={15} /> Aggiungi lavoro <kbd className="ml-1 rounded bg-surface/25 px-1 font-mono text-[11px]">N</kbd>
                  </Button>
                }
              >
                Bastano un titolo e, se vuoi, il cliente: il resto si completa dopo.
              </Empty>
            )
          ) : (
            <>
              {selected.size > 0 && (
                <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 border-b border-line bg-primary-container px-4 py-2 text-body-sm text-on-primary-container">
                  <span className="font-semibold">{selected.size} selezionati</span>
                  <select
                    className="input-sm"
                    value=""
                    onChange={(e) =>
                      e.target.value && applyBulk({ status: e.target.value as Status }, STATUS_LABEL[e.target.value as Status])
                    }
                    aria-label="Cambia stato dei selezionati"
                  >
                    <option value="">Stato…</option>
                    {STATUSES.map((st) => (
                      <option key={st} value={st}>
                        {STATUS_LABEL[st]}
                      </option>
                    ))}
                  </select>
                  <select
                    className="input-sm"
                    value=""
                    onChange={(e) =>
                      e.target.value &&
                      applyBulk(
                        { priority: e.target.value as Priority },
                        `priorità ${PRIORITY_LABEL[e.target.value as Priority].toLowerCase()}`,
                      )
                    }
                    aria-label="Cambia priorità dei selezionati"
                  >
                    <option value="">Priorità…</option>
                    {PRIORITIES.map((p) => (
                      <option key={p} value={p}>
                        {PRIORITY_LABEL[p]}
                      </option>
                    ))}
                  </select>
                  <select
                    className="input-sm"
                    value=""
                    onChange={(e) => {
                      const v = e.target.value;
                      if (!v) return;
                      const id = v === "none" ? null : Number(v);
                      applyBulk({ owner_id: id }, id ? `responsabile ${L.user(id)?.name}` : "senza responsabile");
                    }}
                    aria-label="Assegna i selezionati"
                  >
                    <option value="">Responsabile…</option>
                    <option value="none">Nessuno</option>
                    {L.activeUsers.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name}
                      </option>
                    ))}
                  </select>
                  <select
                    className="input-sm"
                    value=""
                    onChange={(e) => {
                      const v = e.target.value;
                      if (!v) return;
                      const chosen = (itemsQ.data ?? []).filter((w) => selected.has(w.id));
                      if (v === "__new") return void createProjectFor(chosen, me?.id ?? null).then(() => setSelected(new Set()));
                      const id = v === "none" ? null : Number(v);
                      applyBulk({ project_id: id }, id ? `progetto ${L.project(id)?.name}` : "senza progetto");
                    }}
                    aria-label="Sposta i selezionati in un progetto"
                  >
                    <option value="">Progetto…</option>
                    <option value="none">Nessun progetto</option>
                    {L.projects
                      .filter((p) => p.status !== "done")
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    <option value="__new">+ Nuovo progetto…</option>
                  </select>
                  <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setSelected(new Set())}>
                    Deseleziona
                  </Button>
                </div>
              )}
              <div className="overflow-x-auto">
                <table className="w-full text-body-md">
                  <thead className="border-b border-line bg-bg">
                    <tr>
                      <th className="th w-0 pr-0">
                        <ExpandAllButton ids={filtered.map((i) => i.id)} exp={exp} />
                      </th>
                      <th className="th hidden w-8 pr-0 md:table-cell">
                        <input
                          type="checkbox"
                          className="h-4 w-4 accent-primary"
                          checked={allSelected}
                          onChange={() => setSelected(allSelected ? new Set() : new Set(filtered.map((i) => i.id)))}
                          aria-label="Seleziona tutti"
                        />
                      </th>
                      <th className="th">Lavoro</th>
                      {listGroup !== "stato" && <th className="th hidden md:table-cell">Stato</th>}
                      {listGroup !== "priorita" && <th className="th hidden lg:table-cell">Priorità</th>}
                      <th className="th hidden md:table-cell">Responsabile</th>
                      <th className="th hidden md:table-cell">Scadenza</th>
                      <th className="th hidden text-right 2xl:table-cell">Stima / Effettive</th>
                    </tr>
                  </thead>
                  {sections.map((sec) => (
                    <tbody key={sec.key} className="divide-y divide-line border-b border-line last:border-b-0">
                      {sec.title && (
                        <tr className="bg-bg/70">
                          <td colSpan={8} className="px-4 py-2">
                            <button
                              type="button"
                              onClick={() => toggleSection(sec.key)}
                              aria-expanded={!collapsed.has(sec.key)}
                              className="flex w-full items-center gap-2 text-left"
                            >
                              <ChevronRight
                                size={15}
                                className={cx("shrink-0 text-muted transition-transform", !collapsed.has(sec.key) && "rotate-90")}
                              />
                              <SectionLabel section={sec} />
                              <span className="text-body-sm text-muted tabular-nums">{sec.items.length}</span>
                            </button>
                          </td>
                        </tr>
                      )}
                      {!collapsed.has(sec.key) &&
                        sec.items.map((i) => (
                          <Fragment key={i.id}>
                            <tr className={cx("hover:bg-bg", selected.has(i.id) && "bg-primary-container/30")}>
                              <td className="td w-0 pr-0 align-top">
                                <ExpandButton item={i} exp={exp} />
                              </td>
                              <td className="td hidden w-8 pr-0 align-top md:table-cell">
                                <input
                                  type="checkbox"
                                  className="mt-0.5 h-4 w-4 accent-primary"
                                  checked={selected.has(i.id)}
                                  onChange={() => toggle(i.id)}
                                  aria-label={`Seleziona ${itemCode(i.id)}`}
                                />
                              </td>
                              <td className="td md:min-w-[240px]">
                                <div className="flex items-baseline gap-2">
                                  <span className="mono shrink-0">{itemCode(i.id)}</span>
                                  <span className="line-clamp-2">
                                    <TitleCell item={i} />
                                  </span>
                                </div>
                                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-body-sm md:pl-16">
                                  <CategoryCell item={i} />
                                  <span className="md:hidden">
                                    <StatusCell item={i} />
                                  </span>
                                  {i.host && <span className="font-mono text-label-sm text-subtle-fg">{i.host}</span>}
                                  <CustomerCell item={i} />
                                  <ProjectCell item={i} />
                                </div>
                                {/* Telefono: responsabile e scadenza qui, al posto delle colonne. */}
                                <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-body-sm md:hidden">
                                  <OwnerCell item={i} />
                                  <DueCell item={i} />
                                </div>
                              </td>
                              {listGroup !== "stato" && (
                                <td className="td hidden md:table-cell">
                                  <StatusCell item={i} />
                                </td>
                              )}
                              {listGroup !== "priorita" && (
                                <td className="td hidden lg:table-cell">
                                  <PriorityCell item={i} />
                                </td>
                              )}
                              <td className="td hidden md:table-cell">
                                <OwnerCell item={i} />
                              </td>
                              <td className="td hidden text-body-sm whitespace-nowrap md:table-cell">
                                <DueCell item={i} />
                              </td>
                              <td
                                className={cx(
                                  "td hidden text-right text-body-sm whitespace-nowrap tabular-nums 2xl:table-cell",
                                  i.estimate_hours !== null && i.actual_hours > i.estimate_hours && "text-danger",
                                )}
                              >
                                {fmtHours(i.estimate_hours)} / {fmtHours(i.actual_hours)}
                              </td>
                            </tr>
                            {exp.has(i.id) && (
                              <tr>
                                <td colSpan={8} className="p-0">
                                  <ItemPreview id={i.id} />
                                </td>
                              </tr>
                            )}
                          </Fragment>
                        ))}
                    </tbody>
                  ))}
                </table>
              </div>
            </>
          )}
        </Card>
      )}
    </>
  );
}

function Kanban({
  items,
  group,
  onMove,
}: {
  items: WorkItem[];
  group: KanbanGroup;
  onMove: (item: WorkItem, patch: NonNullable<KanbanColumn["patch"]>) => void;
}) {
  const L = useLookups();
  const [over, setOver] = useState<string | null>(null);
  const [openDone, setOpenDone] = useState<Set<string>>(new Set());
  const columns = kanbanColumns(items, group, L.users, todayISO());
  return (
    <div className="grid grid-flow-col auto-cols-[minmax(240px,1fr)] gap-3 overflow-x-auto pb-2">
      {columns.map((c) => {
        const showDone = openDone.has(c.key);
        return (
          <div
            key={c.key}
            onDragOver={(e) => {
              if (!c.patch) return;
              e.preventDefault();
              setOver(c.key);
            }}
            onDragLeave={() => setOver(null)}
            onDrop={(e) => {
              if (!c.patch) return;
              e.preventDefault();
              setOver(null);
              const id = Number(e.dataTransfer.getData("text/plain"));
              const it = items.find((i) => i.id === id);
              const patch = c.patch;
              if (it && (Object.keys(patch) as (keyof typeof patch)[]).some((k) => it[k] !== patch[k])) onMove(it, patch);
            }}
            className={cx(
              "group/col flex min-h-[60vh] flex-col rounded-xl border bg-subtle/60 p-2 transition-colors",
              over === c.key ? "border-primary bg-primary-container/40" : "border-transparent",
            )}
          >
            <div className="mb-2 flex items-center justify-between gap-2 px-1">
              {c.status ? (
                <StatusBadge s={c.status} />
              ) : c.priority ? (
                <PriorityBadge p={c.priority} />
              ) : (
                <span className="truncate text-label-sm font-semibold text-subtle-fg">{c.title}</span>
              )}
              <span className="text-label-sm text-muted">{c.items.length}</span>
            </div>
            {c.patch && c.status !== "done" && <ColumnAdd column={c} />}
            <div className="flex flex-col gap-2">
              {c.items.map((i) => (
                <KanbanCard key={i.id} item={i} />
              ))}
              {c.status === "done" && <p className="px-1 text-label-sm text-muted">Ultimi {KANBAN_DONE_DAYS} giorni</p>}
              {c.done.length > 0 && (
                <button
                  type="button"
                  aria-expanded={showDone}
                  onClick={() =>
                    setOpenDone((cur) => {
                      const n = new Set(cur);
                      if (n.has(c.key)) n.delete(c.key);
                      else n.add(c.key);
                      return n;
                    })
                  }
                  className="flex items-center gap-1 rounded-md px-1 py-1 text-left text-label-sm font-medium text-muted hover:text-fg"
                >
                  <ChevronRight size={14} className={cx("transition-transform", showDone && "rotate-90")} />
                  Completati <span className="font-normal">({c.done.length})</span>
                </button>
              )}
              {showDone && c.done.map((i) => <KanbanCard key={i.id} item={i} />)}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** «Aggiungi lavoro» in cima a una colonna: il nuovo lavoro nasce con lo stato, la priorità o il responsabile della colonna. */
function ColumnAdd({ column: c }: { column: KanbanColumn }) {
  const cats = useCategories();
  const [open, setOpen] = useState(false);
  if (!open)
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="mb-2 flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-2 text-body-sm font-medium text-fg hover:bg-subtle"
      >
        <Plus size={15} className="text-primary" /> Aggiungi lavoro
      </button>
    );
  return (
    <QuickAdd
      compact
      autoFocus
      className="card mb-2 rounded-lg px-1 py-0.5"
      status={c.patch?.status ?? "planned"}
      category={cats.fallback}
      fields={c.patch ?? undefined}
      onCancel={() => setOpen(false)}
      placeholder="Titolo e Invio (Esc per chiudere)"
    />
  );
}

function KanbanCard({ item: i }: { item: WorkItem }) {
  const L = useLookups();
  const [dragging, setDragging] = useState(false);
  const closed = i.status === "done" || i.status === "cancelled";
  return (
    <Link
      to={`/lavori/${i.id}`}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData("text/plain", String(i.id));
        setDragging(true);
      }}
      onDragEnd={() => setDragging(false)}
      className={cx(
        "card flex cursor-grab flex-col gap-2 rounded-xl p-3 shadow-xs transition-[box-shadow,opacity,border-color] hover:border-line-strong hover:shadow-md active:cursor-grabbing",
        dragging && "opacity-40",
      )}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <CategoryBadge c={i.category} />
        {i.tags.slice(0, 2).map((t) => (
          <span key={t} className="max-w-28 truncate rounded bg-subtle px-1.5 py-0.5 text-label-sm text-subtle-fg">
            #{t}
          </span>
        ))}
        <span className="mono ml-auto">{itemCode(i.id)}</span>
      </div>
      <div className="flex items-start gap-2">
        <span className="mt-px">
          <CompleteCheck item={i} size={18} />
        </span>
        <span className={cx("min-w-0 text-body-md leading-snug font-medium break-words", closed && "text-muted line-through")}>
          {i.title}
          <RepeatMark item={i} />
        </span>
      </div>
      <ContextLine item={i} className="truncate text-label-sm" />
      <div className="flex min-h-6 items-center gap-3 text-label-sm text-muted">
        {i.priority !== "normal" && <PriorityBadge p={i.priority} />}
        {i.due_date && !closed && <DueDate item={i} short />}
        {i.tasks_total > 0 && (
          <span
            className={cx("inline-flex items-center gap-1", i.tasks_done === i.tasks_total && "text-success")}
            title="Attività completate"
          >
            <ListChecks size={14} /> {i.tasks_done}/{i.tasks_total}
          </span>
        )}
        <span className="ml-auto">
          <Avatar user={L.user(i.owner_id)} size={22} />
        </span>
      </div>
    </Link>
  );
}
