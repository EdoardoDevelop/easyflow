import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { FolderPlus } from "lucide-react";
import { Button, Card, Empty, ErrorBox, Field, Loading, Modal, PageHeader, Person, Progress, ProjectStatusBadge } from "../components/ui";
import { api, type Project, type ProjectStatus } from "../lib/api";
import { fmtDate, fmtShort } from "../lib/dates";
import { useAction, useLookups, useProjects } from "../lib/hooks";
import { PROJECT_STATUS_LABEL } from "../lib/labels";

export const projectProgress = (p: Project) => (p.total_items ? Math.round((p.done_items / p.total_items) * 100) : 0);

export function Projects() {
  const L = useLookups();
  const q = useProjects();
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
          <Empty>Nessun progetto. Creane uno per raggruppare lavori collegati.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-body-md">
              <thead className="border-b border-line bg-bg">
                <tr>
                  <th className="th">Progetto</th>
                  <th className="th">Cliente</th>
                  <th className="th">Responsabile</th>
                  <th className="th">Stato</th>
                  <th className="th">Date</th>
                  <th className="th text-right">Aperti</th>
                  <th className="th w-44">Avanzamento</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {projects.map((p) => {
                  const pct = projectProgress(p);
                  return (
                    <tr key={p.id} className="hover:bg-bg">
                      <td className="td max-w-[360px]">
                        <Link to={`/progetti/${p.id}`} className="font-medium hover:text-primary">
                          {p.name}
                        </Link>
                        {p.description && <div className="truncate text-body-sm text-muted">{p.description}</div>}
                      </td>
                      <td className="td text-body-sm">{L.customer(p.customer_id)?.name ?? <span className="text-muted">— Interno</span>}</td>
                      <td className="td">
                        <Person user={L.user(p.owner_id)} />
                      </td>
                      <td className="td">
                        <ProjectStatusBadge s={p.status} />
                      </td>
                      <td className="td text-body-sm whitespace-nowrap">
                        {p.start_date || p.end_date ? (
                          `${fmtShort(p.start_date)} – ${fmtDate(p.end_date)}`
                        ) : (
                          <span className="text-muted">Date da definire</span>
                        )}
                      </td>
                      <td className="td text-right tabular-nums">{p.open_items}</td>
                      <td className="td">
                        {p.total_items ? (
                          <div className="flex items-center gap-2">
                            <Progress value={pct} tone={pct === 100 ? "bg-success" : "bg-primary"} />
                            <span className="w-9 text-right text-body-sm tabular-nums">{pct}%</span>
                          </div>
                        ) : (
                          <span className="text-body-sm text-muted">Non iniziato</span>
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
      <div className="grid grid-cols-2 gap-4">
        <Field label="Nome" className="col-span-2">
          <input autoFocus className="input" value={f.name} onChange={(e) => set("name", e.target.value)} />
        </Field>
        <Field label="Descrizione" className="col-span-2">
          <textarea className="input min-h-20" value={f.description} onChange={(e) => set("description", e.target.value)} />
        </Field>
        <Field label="Cliente">
          {newCustomer ? (
            <input className="input" value={newCustomer} onChange={(e) => setNewCustomer(e.target.value)} placeholder="Nome del nuovo cliente" />
          ) : (
            <select
              className="input"
              value={f.customer_id ?? ""}
              onChange={(e) => (e.target.value === "__new" ? setNewCustomer(" ") : set("customer_id", e.target.value ? Number(e.target.value) : null))}
            >
              <option value="">Interno</option>
              {L.customers.filter((c) => !c.archived || c.id === f.customer_id).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
              <option value="__new">+ Nuovo cliente…</option>
            </select>
          )}
        </Field>
        <Field label="Responsabile">
          <select className="input" value={f.owner_id ?? ""} onChange={(e) => set("owner_id", e.target.value ? Number(e.target.value) : null)}>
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
        <Field label="Fine prevista">
          <input type="date" className="input" value={f.end_date} min={f.start_date || undefined} onChange={(e) => set("end_date", e.target.value)} />
        </Field>
        <div className="col-span-2">
          <ErrorBox error={save.error} />
        </div>
      </div>
    </Modal>
  );
}
