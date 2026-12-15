import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { Building2, FolderKanban, FolderPlus } from "lucide-react";
import {
  Button,
  Card,
  Empty,
  ErrorBox,
  Field,
  IconTile,
  Loading,
  Modal,
  PageHeader,
  Person,
  Progress,
  ProjectStatusBadge,
  cx,
} from "../components/ui";
import { api, type Project, type ProjectStatus } from "../lib/api";
import { fmtDate } from "../lib/dates";
import { useAction, useItems, useLookups, useProjects } from "../lib/hooks";
import { PROJECT_STATUS_LABEL } from "../lib/labels";
import { Overlay } from "../components/InlineEdit";
import { toast } from "../components/toast";

/** Cambio al volo dalla tabella dei progetti. */
function patchProject(p: Project, body: Record<string, unknown>, what: string) {
  api
    .patch(`/projects/${p.id}`, body)
    .then(() => toast(`${p.name}: ${what}`))
    .catch((e) => toast(e instanceof Error ? e.message : String(e), { tone: "error" }));
}
import { deadlineText, groupProgress } from "../lib/progress";

/** Scadenza del progetto con quanto manca («tra 5 giorni», in rosso se è passata e il progetto non è completato). */
export function ProjectDeadline({
  p,
  className,
  stacked,
}: {
  p: Pick<Project, "end_date" | "status">;
  className?: string;
  /** Quanto manca sotto la data (tabelle strette). */
  stacked?: boolean;
}) {
  if (!p.end_date) return <span className={cx("text-muted", className)}>Nessuna scadenza</span>;
  const closed = p.status === "done";
  const d = deadlineText(p.end_date);
  return (
    <span className={className}>
      {fmtDate(p.end_date)}
      {!closed && (
        <span
          className={cx(
            stacked ? "block text-body-sm" : "ml-1.5 text-body-sm",
            d.late ? "font-medium text-danger" : d.soon ? "font-medium text-warning-text" : "text-muted",
          )}
        >
          {d.text}
        </span>
      )}
    </span>
  );
}

export function Projects() {
  const L = useLookups();
  const q = useProjects();
  const all = useItems("all").data ?? [];
  const [open, setOpen] = useState(false);
  const projects = q.data ?? [];
  return (
    <>
      <PageHeader
        title="Progetti"
        count={`${projects.length} progetti`}
        description="Raggruppa i lavori collegati quando serve. I lavori autonomi non richiedono un progetto."
        actions={
          <Button variant="primary" onClick={() => setOpen(true)}>
            <FolderPlus size={16} /> Crea progetto
          </Button>
        }
      />
      <Card>
        {q.isLoading ? (
          <Loading />
        ) : projects.length === 0 ? (
          <Empty
            icon={<FolderKanban size={32} />}
            title="Nessun progetto"
            action={
              <Button variant="primary" size="sm" onClick={() => setOpen(true)}>
                Nuovo progetto
              </Button>
            }
          >
            I progetti sono facoltativi: servono a raggruppare lavori collegati (es. «Rinnovo rete uffici») e a vederne l'avanzamento.
          </Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-body-md">
              <thead className="border-b border-line bg-bg">
                <tr>
                  <th className="th">Progetto</th>
                  <th className="th">Cliente</th>
                  <th className="th">Responsabile</th>
                  <th className="th">Stato</th>
                  <th className="th">Scadenza</th>
                  <th className="th w-44">Avanzamento</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {projects.map((p) => {
                  const prog = groupProgress(all.filter((i) => i.project_id === p.id));
                  const pct = prog.pct;
                  return (
                    <tr key={p.id} className="hover:bg-bg">
                      <td className="td max-w-[360px]">
                        <div className="flex items-start gap-3">
                          <IconTile icon={FolderKanban} tone={p.status === "done" ? "slate" : "blue"} size={30} />
                          <div className="min-w-0">
                            <Link to={`/progetti/${p.id}`} className="font-medium hover:text-primary">
                              {p.name}
                            </Link>
                            {p.description && <div className="truncate text-body-sm text-muted">{p.description}</div>}
                          </div>
                        </div>
                      </td>
                      <td className="td text-body-sm">
                        {L.customer(p.customer_id) ? (
                          <span className="inline-flex items-center gap-1.5">
                            <Building2 size={14} className="shrink-0 text-muted" />
                            {L.customer(p.customer_id)!.name}
                          </span>
                        ) : (
                          <span className="text-muted">Interno</span>
                        )}
                      </td>
                      <td className="td">
                        <Overlay
                          label={`Responsabile di ${p.name}`}
                          value={p.owner_id ? String(p.owner_id) : ""}
                          options={[
                            { value: "", label: "Nessuno" },
                            ...L.users.filter((u) => u.active || u.id === p.owner_id).map((u) => ({ value: String(u.id), label: u.name })),
                          ]}
                          onChange={(v) => patchProject(p, { owner_id: v ? Number(v) : null }, "responsabile cambiato")}
                        >
                          <Person user={L.user(p.owner_id)} />
                        </Overlay>
                      </td>
                      <td className="td">
                        <Overlay
                          label={`Stato di ${p.name}`}
                          value={p.status}
                          options={(Object.keys(PROJECT_STATUS_LABEL) as ProjectStatus[]).map((s) => ({
                            value: s,
                            label: PROJECT_STATUS_LABEL[s],
                          }))}
                          onChange={(v) =>
                            patchProject(p, { status: v }, `stato ${PROJECT_STATUS_LABEL[v as ProjectStatus].toLowerCase()}`)
                          }
                        >
                          <ProjectStatusBadge s={p.status} />
                        </Overlay>
                      </td>
                      <td className="td text-body-sm whitespace-nowrap">
                        <ProjectDeadline p={p} stacked />
                      </td>
                      <td className="td">
                        {prog.total ? (
                          <div title={`${prog.done} attività completate su ${prog.total}`}>
                            <div className="flex items-center gap-2">
                              <Progress value={pct} tone={pct === 100 ? "bg-success" : "bg-primary"} />
                              <span className="w-9 text-right text-body-sm tabular-nums">{pct}%</span>
                            </div>
                            <div className="text-label-sm text-muted">
                              {prog.done}/{prog.total} attività · {p.open_items} {p.open_items === 1 ? "lavoro aperto" : "lavori aperti"}
                            </div>
                          </div>
                        ) : (
                          <span className="text-body-sm text-muted">
                            Non iniziato · {p.open_items} {p.open_items === 1 ? "lavoro aperto" : "lavori aperti"}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {open && <ProjectForm onClose={() => setOpen(false)} />}
    </>
  );
}

export function ProjectForm({ project, onClose }: { project?: Project; onClose: () => void }) {
  const L = useLookups();
  const navigate = useNavigate();
  const [f, setF] = useState({
    name: project?.name ?? "",
    description: project?.description ?? "",
    customer_id: project?.customer_id ?? null,
    owner_id: project?.owner_id ?? null,
    status: (project?.status ?? "planned") as ProjectStatus,
    start_date: project?.start_date ?? "",
    end_date: project?.end_date ?? "",
  });
  const [newCustomer, setNewCustomer] = useState("");
  const set = (k: keyof typeof f, v: unknown) => setF((s) => ({ ...s, [k]: v }));
  const save = useAction(async () => {
    let customer_id = f.customer_id;
    if (newCustomer.trim()) customer_id = (await api.post<{ id: number }>("/customers", { name: newCustomer.trim() })).id;
    const body = { ...f, customer_id, start_date: f.start_date || null, end_date: f.end_date || null };
    return project ? api.patch<Project>(`/projects/${project.id}`, body) : api.post<Project>("/projects", body);
  });
  return (
    <Modal
      title={project ? "Modifica progetto" : "Nuovo progetto"}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Annulla</Button>
          <Button
            variant="primary"
            disabled={!f.name.trim() || save.isPending}
            onClick={() =>
              save.mutate(undefined, {
                onSuccess: (p) => {
                  onClose();
                  if (!project) navigate(`/progetti/${p.id}`);
                },
              })
            }
          >
            {project ? "Salva" : "Crea progetto"}
          </Button>
        </>
      }
    >
      <div className="form-grid">
        <Field label="Nome" className="col-span-2">
          <input autoFocus className="input" value={f.name} onChange={(e) => set("name", e.target.value)} />
        </Field>
        <Field label="Descrizione" className="col-span-2">
          <textarea className="input min-h-20" value={f.description} onChange={(e) => set("description", e.target.value)} />
        </Field>
        <Field label="Cliente">
          {newCustomer ? (
            <input
              className="input"
              value={newCustomer}
              onChange={(e) => setNewCustomer(e.target.value)}
              placeholder="Nome del nuovo cliente"
            />
          ) : (
            <select
              className="input"
              value={f.customer_id ?? ""}
              onChange={(e) =>
                e.target.value === "__new" ? setNewCustomer(" ") : set("customer_id", e.target.value ? Number(e.target.value) : null)
              }
            >
              <option value="">Interno</option>
              {L.customers
                .filter((c) => !c.archived || c.id === f.customer_id)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              <option value="__new">+ Nuovo cliente…</option>
            </select>
          )}
        </Field>
        <Field label="Responsabile">
          <select
            className="input"
            value={f.owner_id ?? ""}
            onChange={(e) => set("owner_id", e.target.value ? Number(e.target.value) : null)}
          >
            <option value="">—</option>
            {L.activeUsers.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Stato">
          <select className="input" value={f.status} onChange={(e) => set("status", e.target.value)}>
            {Object.entries(PROJECT_STATUS_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </Field>
        <div />
        <Field label="Inizio">
          <input type="date" className="input" value={f.start_date} onChange={(e) => set("start_date", e.target.value)} />
        </Field>
        <Field label="Scadenza">
          <input
            type="date"
            className="input"
            value={f.end_date}
            min={f.start_date || undefined}
            onChange={(e) => set("end_date", e.target.value)}
          />
        </Field>
        <div className="col-span-2">
          <ErrorBox error={save.error} />
        </div>
      </div>
    </Modal>
  );
}
