// Pannello di controllo degli schermi in ufficio, per gli amministratori. C'è una configurazione predefinita
// (impostazioni del workspace) e ogni schermo può averne una propria (Impostazioni → Schermi in ufficio →
// «Impostazioni» sulla riga dello schermo). Le modifiche arrivano agli schermi con la sincronizzazione.

import { useEffect, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Eye, RefreshCw, Save } from "lucide-react";
import { api } from "../lib/api";
import {
  DEFAULT_DISPLAY,
  ALL_GROUP_LABEL,
  PAGE_LABEL,
  type AllGroup,
  TODAY_COLUMN_LABEL,
  parseDisplayConfig,
  type DisplayConfig,
  type TodayColumn,
} from "../lib/displayConfig";
import { useNavigate } from "react-router";
import { useAction, useLookups, useSettings } from "../lib/hooks";
import { ask } from "./confirm";
import { toast } from "./toast";
import { Avatar, Button, Card, ErrorBox, cx } from "./ui";

const TODAY_ORDER: TodayColumn[] = ["due", "progress", "overdue", "stuck"];

/** Configurazione predefinita: vale per tutti gli schermi che non ne hanno una propria. */
export function DisplayConfigCard() {
  const saved = parseDisplayConfig(useSettings().data?.display_config);
  const save = useAction((c: DisplayConfig) => api.put("/settings", { display_config: JSON.stringify(c) }));
  const apply = (c: DisplayConfig, message: string) =>
    save.mutate(c, {
      onSuccess: () => toast(message),
      onError: (e) => toast(e instanceof Error ? e.message : String(e), { tone: "error" }),
    });
  return (
    <Card
      title="Configurazione predefinita degli schermi"
      actions={<span className="text-body-sm text-muted">Per gli schermi senza impostazioni proprie, entro 30 secondi</span>}
      bodyClass="p-4"
    >
      <DisplayConfigEditor
        saved={saved}
        scope="all"
        saving={save.isPending}
        error={save.error}
        onSave={(c) => apply(c, "Configurazione salvata: gli schermi la applicano entro 30 secondi")}
        extra={
          <Button
            variant="ghost"
            disabled={save.isPending}
            onClick={async () => {
              if (
                await ask({
                  title: "Ricaricare tutti gli schermi?",
                  message: "Ogni schermo acceso, anche quelli con impostazioni proprie, ricarica la pagina entro 30 secondi.",
                  confirmLabel: "Ricarica",
                })
              )
                apply({ ...saved, reload: Date.now() }, "Richiesta inviata: gli schermi si ricaricano entro 30 secondi");
            }}
          >
            <RefreshCw size={14} /> Ricarica tutti gli schermi
          </Button>
        }
      />
    </Card>
  );
}

/** Editor della configurazione (predefinita o di un singolo schermo): salva solo quando si preme «Salva». */
export function DisplayConfigEditor({
  saved,
  onSave,
  saving,
  error,
  extra,
  scope,
}: {
  saved: DisplayConfig;
  onSave: (c: DisplayConfig) => void;
  saving: boolean;
  error: unknown;
  extra?: ReactNode;
  scope: "all" | "one";
}) {
  const L = useLookups();
  const savedKey = JSON.stringify(saved);
  const [cfg, setCfg] = useState<DisplayConfig>(saved);
  // Se un altro amministratore salva mentre la pagina è aperta, si riparte dalla versione nuova.
  useEffect(() => setCfg(JSON.parse(savedKey)), [savedKey]);
  const dirty = JSON.stringify(cfg) !== savedKey;

  const set = <K extends keyof DisplayConfig>(k: K, v: DisplayConfig[K]) => setCfg((c) => ({ ...c, [k]: v }));
  const setWeek = (patch: Partial<DisplayConfig["week"]>) => setCfg((c) => ({ ...c, week: { ...c.week, ...patch } }));
  const setLook = (patch: Partial<DisplayConfig["look"]>) => setCfg((c) => ({ ...c, look: { ...c.look, ...patch } }));
  const movePage = (i: number, d: -1 | 1) =>
    setCfg((c) => {
      const pages = [...c.pages];
      const j = i + d;
      if (j < 0 || j >= pages.length) return c;
      [pages[i], pages[j]] = [pages[j], pages[i]];
      return { ...c, pages };
    });
  const setPage = (i: number, patch: Partial<DisplayConfig["pages"][number]>) =>
    setCfg((c) => ({ ...c, pages: c.pages.map((p, k) => (k === i ? { ...p, ...patch } : p)) }));
  const togglePerson = (id: number) =>
    setWeek({ people: cfg.week.people.includes(id) ? cfg.week.people.filter((p) => p !== id) : [...cfg.week.people, id] });
  const toggleColumn = (col: TodayColumn) => {
    const on = cfg.today.columns.includes(col);
    if (on && cfg.today.columns.length === 1) return;
    set("today", { columns: TODAY_ORDER.filter((c) => (c === col ? !on : cfg.today.columns.includes(c))) });
  };

  // L'anteprima si apre in questa finestra, con l'accesso già fatto: una finestra nuova del browser (e dall'app
  // desktop il browser di sistema) non ha la sessione e mostrava «Questo schermo non è collegato».
  const navigate = useNavigate();
  const preview = () => navigate(`/schermo?config=${encodeURIComponent(JSON.stringify(cfg))}`);
  const noPages = !cfg.pages.some((p) => p.on);

  return (
    <div className="space-y-6">
      {/* Pagine */}
      <section>
        <h3 className="mb-2 font-medium">Pagine e durata</h3>
        <ul className="divide-y divide-line rounded-md border border-line">
          {cfg.pages.map((p, i) => (
            <li key={p.key} className={cx("flex flex-wrap items-center gap-3 px-3 py-2", !p.on && "opacity-60")}>
              <input
                type="checkbox"
                className="h-4 w-4 accent-primary"
                checked={p.on}
                onChange={(e) => setPage(i, { on: e.target.checked })}
                aria-label={`Mostra ${PAGE_LABEL[p.key]}`}
              />
              <span className="min-w-0 flex-1 text-body-md">
                <span className="mono mr-2">{i + 1}.</span>
                {PAGE_LABEL[p.key]}
              </span>
              <label className="flex items-center gap-1.5 text-body-sm text-muted">
                <input
                  type="number"
                  min={5}
                  max={600}
                  className="input-sm w-20"
                  value={p.seconds}
                  onChange={(e) => setPage(i, { seconds: Math.min(600, Math.max(5, Number(e.target.value) || 5)) })}
                />
                secondi
              </label>
              <span className="flex">
                <Button size="sm" variant="ghost" disabled={i === 0} onClick={() => movePage(i, -1)} aria-label="Sposta prima">
                  <ArrowUp size={14} />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={i === cfg.pages.length - 1}
                  onClick={() => movePage(i, 1)}
                  aria-label="Sposta dopo"
                >
                  <ArrowDown size={14} />
                </Button>
              </span>
            </li>
          ))}
        </ul>
        <p className="mt-1 text-label-sm text-muted">
          Se una pagina non entra in uno schermo viene divisa in più schermate, ognuna con questa durata.
        </p>
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Settimana */}
        <section className="space-y-3">
          <h3 className="font-medium">Settimana del team</h3>
          <label className="flex items-center justify-between gap-3 text-body-md">
            Giorni
            <select
              className="input-sm"
              value={cfg.week.days}
              onChange={(e) => setWeek({ days: e.target.value as DisplayConfig["week"]["days"] })}
            >
              <option value="auto">Lun–ven, sabato e domenica se usati</option>
              <option value="5">Sempre lunedì–venerdì</option>
              <option value="7">Sempre lunedì–domenica</option>
            </select>
          </label>
          <label className="flex items-center justify-between gap-3 text-body-md">
            Giornata lavorativa (linea «adesso»)
            <span className="flex items-center gap-1">
              <select
                className="input-sm"
                value={cfg.week.dayStart}
                onChange={(e) => setWeek({ dayStart: Number(e.target.value) })}
                aria-label="Inizio giornata"
              >
                {Array.from({ length: 24 }, (_, h) => h)
                  .filter((h) => h < cfg.week.dayEnd)
                  .map((h) => (
                    <option key={h} value={h}>
                      {h}:00
                    </option>
                  ))}
              </select>
              –
              <select
                className="input-sm"
                value={cfg.week.dayEnd}
                onChange={(e) => setWeek({ dayEnd: Number(e.target.value) })}
                aria-label="Fine giornata"
              >
                {Array.from({ length: 24 }, (_, h) => h + 1)
                  .filter((h) => h > cfg.week.dayStart)
                  .map((h) => (
                    <option key={h} value={h}>
                      {h}:00
                    </option>
                  ))}
              </select>
            </span>
          </label>
          <Toggle label="Riga «Non assegnati»" checked={cfg.week.unassigned} onChange={(v) => setWeek({ unassigned: v })} />
          <Toggle label="Attività del Gantt su lavori di altri" checked={cfg.week.tasks} onChange={(v) => setWeek({ tasks: v })} />
          <div>
            <div className="mb-1 text-body-md">
              Persone{" "}
              <span className="text-body-sm text-muted">({cfg.week.people.length ? `${cfg.week.people.length} scelte` : "tutte"})</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {L.activeUsers.map((u) => {
                const on = cfg.week.people.includes(u.id);
                return (
                  <button
                    key={u.id}
                    type="button"
                    onClick={() => togglePerson(u.id)}
                    className={cx(
                      "flex items-center gap-1.5 rounded-full border py-0.5 pr-2.5 pl-0.5 text-body-sm",
                      on
                        ? "border-primary bg-primary-container text-on-primary-container"
                        : "border-line text-subtle-fg hover:border-line-strong",
                    )}
                  >
                    <Avatar user={u} size={20} /> {u.name}
                  </button>
                );
              })}
            </div>
            <p className="mt-1 text-label-sm text-muted">Nessuna selezionata = tutte le persone attive.</p>
          </div>
        </section>

        <div className="space-y-6">
          {/* Oggi */}
          <section className="space-y-2">
            <h3 className="font-medium">Oggi</h3>
            {TODAY_ORDER.map((c) => (
              <Toggle key={c} label={TODAY_COLUMN_LABEL[c]} checked={cfg.today.columns.includes(c)} onChange={() => toggleColumn(c)} />
            ))}
          </section>

          {/* Scadenze */}
          <section className="space-y-2">
            <h3 className="font-medium">Prossime scadenze</h3>
            <label className="flex items-center justify-between gap-3 text-body-md">
              Periodo
              <select className="input-sm" value={cfg.upcoming.days} onChange={(e) => set("upcoming", { days: Number(e.target.value) })}>
                {[7, 14, 21, 30, 60, 90].map((d) => (
                  <option key={d} value={d}>
                    prossimi {d} giorni
                  </option>
                ))}
              </select>
            </label>
          </section>

          {/* Tutti i lavori */}
          <section className="space-y-2">
            <h3 className="font-medium">Tutti i lavori da fare</h3>
            <label className="flex items-center justify-between gap-3 text-body-md">
              Raggruppa
              <select className="input-sm" value={cfg.all.group} onChange={(e) => set("all", { group: e.target.value as AllGroup })}>
                {(Object.keys(ALL_GROUP_LABEL) as AllGroup[]).map((g) => (
                  <option key={g} value={g}>
                    {ALL_GROUP_LABEL[g].toLowerCase()}
                  </option>
                ))}
              </select>
            </label>
          </section>

          {/* Aspetto */}
          <section className="space-y-2">
            <h3 className="font-medium">Aspetto</h3>
            <label className="flex items-center justify-between gap-3 text-body-md">
              Tema
              <select className="input-sm" value={cfg.look.theme} onChange={(e) => setLook({ theme: e.target.value as "dark" | "light" })}>
                <option value="dark">Scuro (consigliato per i televisori)</option>
                <option value="light">Chiaro</option>
              </select>
            </label>
            <label className="flex items-center justify-between gap-3 text-body-md">
              Dimensione del testo
              <span className="flex items-center gap-2">
                <input
                  type="range"
                  min={70}
                  max={160}
                  step={5}
                  className="accent-primary"
                  value={cfg.look.scale}
                  onChange={(e) => setLook({ scale: Number(e.target.value) })}
                />
                <span className="w-12 text-right tabular-nums">{cfg.look.scale}%</span>
              </span>
            </label>
            <Toggle label="Orologio e data in alto" checked={cfg.look.clock} onChange={(v) => setLook({ clock: v })} />
          </section>
        </div>
      </div>

      {/* Avviso */}
      <section>
        <h3 className="mb-1 font-medium">{scope === "all" ? "Avviso per tutti gli schermi" : "Avviso per questo schermo"}</h3>
        <input
          className="input"
          maxLength={200}
          placeholder="es. Manutenzione firewall stasera dalle 20 alle 22"
          value={cfg.message}
          onChange={(e) => set("message", e.target.value)}
        />
        <p className="mt-1 text-label-sm text-muted">
          {scope === "all"
            ? "Una riga ben visibile in alto su ogni schermo, anche quelli con impostazioni proprie che non hanno un avviso loro. Lascia vuoto per toglierla."
            : "Vuoto = mostra l'avviso predefinito (se c'è)."}
        </p>
      </section>

      <ErrorBox error={error} />
      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
        <Button variant="primary" disabled={(scope === "all" && !dirty) || saving || noPages} onClick={() => onSave(cfg)}>
          <Save size={14} /> Salva e applica
        </Button>
        <Button onClick={preview} disabled={noPages}>
          <Eye size={14} /> Anteprima
        </Button>
        {extra}
        {dirty && (
          <Button variant="ghost" onClick={() => setCfg(saved)}>
            Annulla modifiche
          </Button>
        )}
        <Button variant="ghost" className="ml-auto" onClick={() => setCfg({ ...DEFAULT_DISPLAY, reload: cfg.reload })}>
          Valori predefiniti
        </Button>
        {noPages && <p className="w-full text-body-sm text-danger">Attiva almeno una pagina.</p>}
      </div>
    </div>
  );
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-3 text-body-md">
      {label}
      <input type="checkbox" className="h-4 w-4 accent-primary" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}
