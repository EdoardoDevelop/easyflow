import { useEffect, useState } from "react";
import { ZammadCard } from "../components/Zammad";
import { ask } from "../components/confirm";
import { Link, useLocation } from "react-router";
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  Check,
  CloudDownload,
  Download,
  Copy,
  KeyRound,
  Monitor,
  Plus,
  RefreshCw,
  Server,
  SlidersHorizontal,
  Trash2,
  UserPlus,
} from "lucide-react";
import { describeSync, syncAgo } from "../components/SyncIndicator";
import { useQuery } from "@tanstack/react-query";
import { DESKTOP_DOWNLOAD_PATH, isDesktop, serverLabel, serverUrl } from "../lib/config";
import { fmtAgo, fmtDateTime } from "../lib/dates";
import { clearRejected, syncNow, useSyncStatus } from "../lib/local/sync";
import { APP_VERSION, checkForUpdate, useAppUpdate } from "../lib/appUpdate";
import { changeServer } from "./Auth";
import { Avatar, Button, Card, CategoryBadge, ErrorBox, Field, Modal, PageHeader, Pill } from "../components/ui";
import { api, type CategoryDef, type Role, type User } from "../lib/api";
import { useAction, useCategories, useItems, useLookups, useMe, useSettings } from "../lib/hooks";
import { CATEGORY_COLORS, ROLE_LABEL, categoryColor } from "../lib/labels";
import { DisplayConfigCard, DisplayConfigEditor } from "../components/DisplayConfigCard";
import { parseDisplayConfig } from "../lib/displayConfig";
import { toast } from "../components/toast";

export function SettingsPage() {
  const me = useMe().data!;
  const admin = me.role === "admin";
  const L = useLookups();
  const settings = useSettings().data;
  const [s, setS] = useState<Record<string, string>>({});
  useEffect(() => settings && setS(settings), [settings]);
  const saveSettings = useAction(() => api.put("/settings", s));
  const [invite, setInvite] = useState(false);
  const [pwFor, setPwFor] = useState<User | null>(null);
  const updUser = useAction(({ id, ...body }: { id: number } & Partial<User>) => api.patch(`/users/${id}`, body));

  return (
    <>
      <PageHeader
        title="Impostazioni"
        description="Configurazione essenziale del workspace."
        actions={
          admin && (
            <Button variant="primary" disabled={saveSettings.isPending} onClick={() => saveSettings.mutate()}>
              {saveSettings.isSuccess ? "Preferenze salvate" : "Salva preferenze"}
            </Button>
          )
        }
      />
      <div className="space-y-6">
        <ErrorBox error={saveSettings.error ?? updUser.error} />
        <ConnectionCard />
        <ClaudeCard />
        <ZammadCard />
        {admin && <DisplaysCard />}
        {admin && <DisplayConfigCard />}

        <Card
          title={`Persone e ruoli (${L.users.length})`}
          actions={
            admin && (
              <Button size="sm" onClick={() => setInvite(true)}>
                <UserPlus size={14} /> Aggiungi persona
              </Button>
            )
          }
        >
          <div className="overflow-x-auto">
            <table className="w-full text-body-md">
              <thead className="border-b border-line bg-bg">
                <tr>
                  <th className="th">Persona</th>
                  <th className="th">Mansione</th>
                  <th className="th">Ruolo</th>
                  <th className="th">Capacità (h/sett.)</th>
                  <th className="th">Stato</th>
                  <th className="th text-right">Accesso</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {L.users.map((u) => (
                  <tr key={u.id} className={u.active ? "" : "opacity-55"}>
                    <td className="td">
                      <div className="flex items-center gap-3">
                        <Avatar user={u} size={30} />
                        <div>
                          <div className="font-medium">
                            {u.name} {u.id === me.id && <span className="text-body-sm text-muted">(tu)</span>}
                          </div>
                          <div className="text-body-sm text-muted">{u.email}</div>
                        </div>
                      </div>
                    </td>
                    <td className="td">
                      {admin ? (
                        <input
                          key={u.title}
                          className="input-sm w-56"
                          defaultValue={u.title}
                          onBlur={(e) => e.target.value !== u.title && updUser.mutate({ id: u.id, title: e.target.value })}
                        />
                      ) : (
                        u.title || "—"
                      )}
                    </td>
                    <td className="td">
                      {admin && u.id !== me.id ? (
                        <select className="input-sm" value={u.role} onChange={(e) => updUser.mutate({ id: u.id, role: e.target.value as Role })}>
                          {Object.entries(ROLE_LABEL).map(([k, v]) => (
                            <option key={k} value={k}>
                              {v}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <Pill className={u.role === "admin" ? "bg-primary-container text-on-primary-container" : "bg-subtle text-subtle-fg"}>
                          {ROLE_LABEL[u.role]}
                        </Pill>
                      )}
                    </td>
                    <td className="td">
                      {admin ? (
                        <input
                          key={u.capacity_hours}
                          type="number"
                          min={0}
                          max={80}
                          className="input-sm w-20"
                          defaultValue={u.capacity_hours}
                          onBlur={(e) => Number(e.target.value) !== u.capacity_hours && updUser.mutate({ id: u.id, capacity_hours: Number(e.target.value) })}
                        />
                      ) : (
                        u.capacity_hours
                      )}
                    </td>
                    <td className="td">
                      {admin && u.id !== me.id ? (
                        <label className="inline-flex items-center gap-2 text-body-sm">
                          <input type="checkbox" checked={u.active} onChange={(e) => updUser.mutate({ id: u.id, active: e.target.checked })} />
                          {u.active ? "Attivo" : "Disattivato"}
                        </label>
                      ) : (
                        <span className="text-body-sm">{u.active ? "Attivo" : "Disattivato"}</span>
                      )}
                    </td>
                    <td className="td text-right">
                      {(admin || u.id === me.id) && (
                        <Button size="sm" variant="ghost" onClick={() => setPwFor(u)}>
                          <KeyRound size={14} /> {u.id === me.id ? "Cambia password" : "Imposta password"}
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="border-t border-line px-4 py-2.5 text-label-sm text-muted">
            Amministratore: gestisce persone e impostazioni. Pianificatore: può eliminare progetti e lavori e registrare ore per gli altri. Membro: lavora sui
            propri lavori e sulle proprie ore.
          </p>
        </Card>

        <Card title="Categorie di lavoro" bodyClass="p-4">
          <CategoriesManager canManage={me.role !== "member"} />
        </Card>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card title="Workspace" bodyClass="p-4 space-y-4">
            <Field label="Nome del team">
              <input className="input" disabled={!admin} value={s.team_name ?? ""} onChange={(e) => setS({ ...s, team_name: e.target.value })} />
            </Field>
            <Field label="Capacità settimanale predefinita (ore, lun–ven)">
              <input
                type="number"
                className="input w-32"
                disabled={!admin}
                value={s.weekly_capacity ?? "40"}
                onChange={(e) => setS({ ...s, weekly_capacity: e.target.value })}
              />
            </Field>
            <label className="flex items-center gap-2 text-body-md">
              <input
                type="checkbox"
                disabled={!admin}
                checked={s.billable_flag === "true"}
                onChange={(e) => setS({ ...s, billable_flag: String(e.target.checked) })}
              />
              Mostra il flag «fatturabile» sulle ore <span className="text-body-sm text-muted">(prossimamente)</span>
            </label>
            <label className="flex items-center gap-2 text-body-md">
              <input
                type="checkbox"
                disabled={!admin}
                checked={s.timesheet_approval === "true"}
                onChange={(e) => setS({ ...s, timesheet_approval: String(e.target.checked) })}
              />
              Richiedi l'approvazione dei timesheet <span className="text-body-sm text-muted">(prossimamente)</span>
            </label>
          </Card>

          <Card title="Clienti" bodyClass="p-4 space-y-3">
            <p className="text-body-md">
              {L.customers.filter((c) => !c.archived).length} clienti attivi
              {L.customers.some((c) => c.archived) && `, ${L.customers.filter((c) => c.archived).length} archiviati`}.
            </p>
            <p className="text-body-sm text-muted">Contatti, note, archiviazione ed eliminazione dei clienti si gestiscono nella pagina dedicata.</p>
            <Link to="/clienti" className="inline-flex items-center gap-1.5 text-body-md font-medium text-primary hover:underline">
              Apri l'anagrafica clienti →
            </Link>
          </Card>
        </div>
      </div>
      {invite && <InviteModal onClose={() => setInvite(false)} />}
      {pwFor && <PasswordModal user={pwFor} self={pwFor.id === me.id} onClose={() => setPwFor(null)} />}
    </>
  );
}

function InviteModal({ onClose }: { onClose: () => void }) {
  const settings = useSettings().data;
  const [f, setF] = useState({ name: "", email: "", role: "member" as Role, title: "", password: "" });
  const save = useAction(() =>
    api.post("/users", { ...f, capacity_hours: Number(settings?.weekly_capacity ?? 40), password: f.password || undefined }),
  );
  const set = (k: keyof typeof f, v: string) => setF((s) => ({ ...s, [k]: v }));
  return (
    <Modal
      title="Aggiungi persona"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Annulla</Button>
          <Button variant="primary" disabled={!f.name || !f.email || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: onClose })}>
            Aggiungi
          </Button>
        </>
      }
    >
      <div className="form-grid">
        <Field label="Nome e cognome" className="col-span-2">
          <input autoFocus className="input" value={f.name} onChange={(e) => set("name", e.target.value)} />
        </Field>
        <Field label="Email (serve per accedere)" className="col-span-2">
          <input type="email" className="input" value={f.email} onChange={(e) => set("email", e.target.value)} />
        </Field>
        <Field label="Mansione">
          <input className="input" value={f.title} onChange={(e) => set("title", e.target.value)} />
        </Field>
        <Field label="Ruolo">
          <select className="input" value={f.role} onChange={(e) => set("role", e.target.value)}>
            {Object.entries(ROLE_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Password iniziale (facoltativa, min. 8 caratteri)" className="col-span-2">
          <input type="password" autoComplete="new-password" className="input" value={f.password} onChange={(e) => set("password", e.target.value)} />
        </Field>
        <p className="col-span-2 text-body-sm text-muted">
          Senza password la persona compare nel team ma non può accedere finché non gliene imposti una. Comunicala tu, a voce o con un canale sicuro.
        </p>
        <div className="col-span-2">
          <ErrorBox error={save.error} />
        </div>
      </div>
    </Modal>
  );
}

function PasswordModal({ user, self, onClose }: { user: User; self: boolean; onClose: () => void }) {
  const [pw, setPw] = useState("");
  const [confirm, setConfirm] = useState("");
  const save = useAction(() => api.patch(`/users/${user.id}`, { password: pw }));
  const mismatch = confirm.length > 0 && pw !== confirm;
  return (
    <Modal
      title={self ? "Cambia la tua password" : `Password di ${user.name}`}
      onClose={onClose}
      width="max-w-md"
      footer={
        <>
          <Button onClick={onClose}>Annulla</Button>
          <Button variant="primary" disabled={pw.length < 8 || pw !== confirm || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: onClose })}>
            Salva password
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Nuova password (min. 8 caratteri)">
          <input autoFocus type="password" autoComplete="new-password" className="input" value={pw} onChange={(e) => setPw(e.target.value)} />
        </Field>
        <Field label="Ripeti la password">
          <input type="password" autoComplete="new-password" className="input" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </Field>
        {mismatch && <p className="text-body-sm text-danger">Le password non coincidono.</p>}
        <ErrorBox error={save.error} />
      </div>
    </Modal>
  );
}

const METHOD_LABEL: Record<string, string> = { POST: "Creazione", PATCH: "Modifica", PUT: "Modifica", DELETE: "Eliminazione" };

/** Stato del collegamento con la VPS e della copia locale dei dati. */
function ConnectionCard() {
  const s = useSyncStatus();
  const d = describeSync(s);
  const { hash } = useLocation();
  useEffect(() => {
    if (hash === "#connessione") document.getElementById("connessione")?.scrollIntoView({ block: "start" });
  }, [hash]);

  return (
    <div id="connessione">
      <Card
        title="Connessione e sincronizzazione"
        actions={
          <div className="flex gap-2">
            <Button size="sm" disabled={s.syncing} onClick={() => void syncNow()}>
              <RefreshCw size={14} className={s.syncing ? "animate-spin" : undefined} /> Sincronizza ora
            </Button>
            <Button
              size="sm"
              disabled={s.syncing}
              title="Scarica di nuovo tutti i dati dal server"
              onClick={() => void syncNow({ full: true })}
            >
              <CloudDownload size={14} /> Riscarica tutto
            </Button>
          </div>
        }
        bodyClass="p-4"
      >
        <dl className="grid grid-cols-1 gap-4 text-body-md sm:grid-cols-2 xl:grid-cols-4">
          <div>
            <dt className="label">Server</dt>
            <dd className="flex items-center gap-1.5 font-medium">
              <Server size={14} className="text-muted" /> {serverLabel()}
              {isDesktop && (
                <button
                  className="ml-1 text-body-sm font-normal text-primary hover:underline"
                  onClick={() => {
                    const msg = s.pending
                      ? `Ci sono ${s.pending} modifiche non inviate: cambiando server andranno perse. Continuare?`
                      : "Cambiare server? I dati salvati su questo PC verranno cancellati e riscaricati dal nuovo server.";
                    void ask({ title: "Cambiare server?", message: msg, confirmLabel: "Cambia server", danger: true }).then((ok) => {
                      if (ok) void changeServer();
                    });
                  }}
                >
                  cambia
                </button>
              )}
            </dd>
          </div>
          <div>
            <dt className="label">Stato</dt>
            <dd className="font-medium">{d.label}</dd>
            <dd className="text-body-sm text-muted">{d.detail}</dd>
          </div>
          <div>
            <dt className="label">Ultima sincronizzazione</dt>
            <dd className="font-medium">{syncAgo(s.syncedAt)}</dd>
          </div>
          <div>
            <dt className="label">Modifiche in coda</dt>
            <dd className="font-medium tabular-nums">{s.pending}</dd>
            <dd className="text-body-sm text-muted">Inviate in automatico quando c'è rete</dd>
          </div>
        </dl>
        <p className="mt-4 text-body-sm text-muted">
          I dati sono condivisi da tutto il team sul server e salvati anche su questo dispositivo: puoi lavorare offline e le
          modifiche vengono inviate alla VPS appena torna la connessione. Se due persone modificano lo stesso campo, vale l'ultima
          modifica arrivata al server.
        </p>
        <AppVersion />
        {s.rejected.length > 0 && (
          <div className="mt-4 rounded-md border border-warning bg-warning-bg p-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-body-md font-medium text-warning-text">Modifiche non accettate dal server ({s.rejected.length})</span>
              <Button size="sm" onClick={clearRejected}>
                Ho capito
              </Button>
            </div>
            <ul className="space-y-1 text-body-sm">
              {s.rejected.map((r, i) => (
                <li key={i}>
                  <span className="font-medium">{METHOD_LABEL[r.method] ?? r.method}</span> <code className="text-muted">{r.path}</code> — {r.message}{" "}
                  <span className="text-muted">({syncAgo(r.at)})</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Card>
    </div>
  );
}

/** Versione installata e controllo manuale degli aggiornamenti (app desktop dalle release, PWA dalla VPS). */
function AppVersion() {
  const s = useAppUpdate();
  const u = s.update;
  let status = "";
  if (s.checking) status = "Controllo in corso…";
  else if (u.kind === "desktop") status = `Disponibile la versione ${u.version}`;
  else if (u.kind === "web") status = "Nuova versione pubblicata sulla VPS: ricarica la pagina";
  else if (s.checkedAt) status = `Aggiornata (controllo ${syncAgo(s.checkedAt)})`;
  return (
    <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line pt-4 text-body-md">
      <span>
        <span className="label mr-2">Versione</span>
        <span className="font-medium tabular-nums">EasyFlow {APP_VERSION}</span>
        {isDesktop && <span className="text-muted"> · app per Windows</span>}
      </span>
      {status && <span className="text-body-sm text-muted">{status}</span>}
      {!isDesktop && (
        <a
          href={DESKTOP_DOWNLOAD_PATH}
          className="inline-flex items-center gap-1.5 text-body-sm text-primary hover:underline sm:ml-auto"
          title="Installer dell'ultima versione: poi l'app si aggiorna da sola"
        >
          <Download size={14} /> Scarica l'app per Windows
        </a>
      )}
      <Button
        size="sm"
        className={isDesktop ? "sm:ml-auto" : undefined}
        disabled={s.checking}
        onClick={() =>
          void checkForUpdate({ manual: true })
            .then((r) => {
              if (r.kind === "none") toast("EasyFlow è aggiornato.", { tone: "info" });
            })
            .catch((e) => toast(`Controllo degli aggiornamenti non riuscito: ${e instanceof Error ? e.message : String(e)}`, { tone: "error" }))
        }
      >
        <Download size={14} /> Controlla aggiornamenti
      </Button>
    </div>
  );
}

type ApiToken = {
  id: number;
  name: string;
  prefix: string;
  created_at: string;
  last_used_at: string | null;
  /** Collegamento fatto con il login (connettore di claude.ai / app Claude), non una chiave creata qui. */
  oauth?: boolean;
  token?: string;
};

function CopyBox({ text, multiline }: { text: string; multiline?: boolean }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setDone(true);
      setTimeout(() => setDone(false), 1500);
    } catch {
      /* Senza appunti si può sempre selezionare il testo a mano. */
    }
  };
  return (
    <div className="flex items-start gap-2">
      <pre
        className={`min-w-0 flex-1 select-all overflow-x-auto rounded-md border border-line bg-bg px-3 py-2 font-mono text-body-sm ${
          multiline ? "whitespace-pre" : "whitespace-pre-wrap break-all"
        }`}
      >
        {text}
      </pre>
      <Button size="sm" type="button" onClick={() => void copy()}>
        {done ? <Check size={14} /> : <Copy size={14} />} {done ? "Copiato" : "Copia"}
      </Button>
    </div>
  );
}

/** Chiavi personali e istruzioni per collegare Claude (MCP) a EasyFlow. */
function ClaudeCard() {
  const tokens = useQuery({ queryKey: ["tokens"], queryFn: () => api.get<ApiToken[]>("/tokens"), staleTime: 0, retry: false, meta: { network: true } });
  const [name, setName] = useState("");
  const [created, setCreated] = useState<ApiToken | null>(null);
  const add = useAction(() => api.post<ApiToken>("/tokens", { name: name.trim() }));
  const del = useAction((id: number) => api.del(`/tokens/${id}`));
  const mcpUrl = `${serverUrl() || location.origin}/mcp`;
  const list = tokens.data ?? [];

  return (
    <Card title="Collegamento a Claude" bodyClass="p-4 space-y-4">
      <p className="text-body-md">
        Collega Claude (Claude Code o l'app Claude) a EasyFlow: potrà leggere e riassumere lavori, clienti, progetti e ore, crearli e
        aggiornarli, commentare, gestire attività e traguardi e registrare ore <strong>a nome tuo</strong>, con i tuoi stessi permessi.
      </p>
      <details className="rounded-md border border-line p-3 text-body-sm">
        <summary className="cursor-pointer font-medium">Cosa puoi chiedere</summary>
        <ul className="mt-2 list-disc space-y-0.5 pl-5 text-muted">
          <li>«Cosa devo fare oggi?» · «Com'è messo il team questa settimana?» · «Cosa è fermo da più di due settimane?»</li>
          <li>«Agenda della settimana di Marco» · «Chi è più carico?»</li>
          <li>«Talenti: cambio telefono interno 200, entro venerdì, a Luca»</li>
          <li>«Trasforma questa email in lavori» (incolla il testo) · «Chiudi EF-12, EF-15 e EF-18»</li>
          <li>«Rapporto di novembre per Talenti da mandare al cliente» · «Ore per cliente del mese scorso»</li>
          <li>«Registra 1,5 ore su EF-40: sostituito switch» · «Correggi le ore di ieri su EF-40: erano 2»</li>
          <li>«Crea il progetto Nuovo server per Talenti con consegna il 20 gennaio» · «A che punto è il progetto?»</li>
        </ul>
        <p className="mt-2 text-muted">
          Ci sono anche richieste pronte (rapporto per un cliente, riepilogo della settimana, pianifica la giornata, da email a lavori,
          chiusura della giornata, controllo delle scadenze): in Claude Code si richiamano con <span className="font-mono">/</span>, su
          claude.ai dal menu «+» del connettore.
        </p>
      </details>
      <div>
        <span className="label">Indirizzo MCP</span>
        <CopyBox text={mcpUrl} />
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="rounded-md border border-line p-3">
          <div className="mb-1 font-medium">claude.ai, app Claude per desktop e smartphone</div>
          <ol className="list-decimal space-y-0.5 pl-5 text-body-sm text-muted">
            <li>Su claude.ai apri Impostazioni → Connettori → Aggiungi connettore personalizzato.</li>
            <li>Nome «EasyFlow», URL: l'indirizzo MCP qui sopra.</li>
            <li>Premi Connetti e accedi con email e password di EasyFlow.</li>
          </ol>
          <p className="mt-1 text-body-sm text-muted">Il connettore compare poi anche nell'app Claude sul telefono e sul PC. Non serve nessuna chiave.</p>
        </div>
        <div className="rounded-md border border-line p-3">
          <div className="mb-1 font-medium">Claude Code</div>
          <p className="text-body-sm text-muted">
            Crea qui sotto una chiave personale: ti verrà mostrato il comando da incollare nel terminale.
          </p>
        </div>
      </div>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          add.mutate(undefined, {
            onSuccess: (t) => {
              setCreated(t);
              setName("");
            },
          });
        }}
      >
        <Field label="Nuova chiave personale" className="min-w-0 flex-1 sm:max-w-sm">
          <input
            className="input"
            placeholder="es. Claude sul PC dell'ufficio"
            maxLength={60}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Button variant="primary" type="submit" disabled={!name.trim() || add.isPending}>
          <KeyRound size={14} /> Crea chiave
        </Button>
      </form>
      <ErrorBox error={add.error ?? del.error} />
      {tokens.isError ? (
        <p className="text-body-sm text-muted">Le chiavi si gestiscono solo con il server raggiungibile.</p>
      ) : list.length === 0 ? (
        <p className="text-body-sm text-muted">{tokens.isLoading ? "Caricamento…" : "Nessun collegamento attivo."}</p>
      ) : (
        <div className="overflow-x-auto rounded-md border border-line">
          <table className="w-full text-body-md">
            <thead className="border-b border-line bg-bg">
              <tr>
                <th className="th">Nome</th>
                <th className="th">Tipo</th>
                <th className="th">Creata</th>
                <th className="th">Ultimo utilizzo</th>
                <th className="th" />
              </tr>
            </thead>
            <tbody>
              {list.map((t) => (
                <tr key={t.id} className="border-b border-line last:border-0">
                  <td className="td font-medium">{t.name}</td>
                  <td className="td text-body-sm text-muted">
                    {t.oauth ? <Pill className="bg-subtle text-subtle-fg">accesso con login</Pill> : <span className="font-mono">{t.prefix}…</span>}
                  </td>
                  <td className="td text-muted">{fmtDateTime(t.created_at)}</td>
                  <td className="td text-muted">{t.last_used_at ? fmtAgo(t.last_used_at) : "mai"}</td>
                  <td className="td text-right">
                    <Button
                      size="sm"
                      disabled={del.isPending}
                      onClick={async () => {
                        if (
                          await ask({
                            title: t.oauth ? `Scollegare «${t.name}»?` : `Revocare la chiave «${t.name}»?`,
                            message: t.oauth
                              ? "Per riusarlo andrà ricollegato dalle impostazioni dei connettori di Claude."
                              : "Claude collegato con questa chiave non potrà più accedere.",
                            confirmLabel: t.oauth ? "Scollega" : "Revoca",
                            danger: true,
                          })
                        )
                          del.mutate(t.id);
                      }}
                    >
                      <Trash2 size={14} /> Revoca
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {created?.token && <NewTokenModal token={created.token} name={created.name} mcpUrl={mcpUrl} onClose={() => setCreated(null)} />}
    </Card>
  );
}

function NewTokenModal({ token, name, mcpUrl, onClose }: { token: string; name: string; mcpUrl: string; onClose: () => void }) {
  const desktopConfig = JSON.stringify(
    {
      mcpServers: {
        easyflow: {
          command: "npx",
          args: ["-y", "mcp-remote", mcpUrl, "--header", "Authorization:${EASYFLOW_AUTH}"],
          env: { EASYFLOW_AUTH: `Bearer ${token}` },
        },
      },
    },
    null,
    2,
  );
  return (
    <Modal
      title={`Chiave «${name}» creata`}
      onClose={onClose}
      width="max-w-2xl"
      footer={
        <Button variant="primary" onClick={onClose}>
          Ho copiato la chiave
        </Button>
      }
    >
      <div className="space-y-4 text-body-md">
        <p className="rounded-md border border-warning bg-warning-bg p-3 text-warning-text">
          Copiala adesso: per sicurezza non verrà più mostrata. Se la perdi, revocala e creane un'altra. Non condividerla: chi la
          possiede agisce a nome tuo.
        </p>
        <div>
          <span className="label">Chiave</span>
          <CopyBox text={token} />
        </div>
        <div>
          <span className="label">Claude Code: incolla nel terminale</span>
          <CopyBox text={`claude mcp add --transport http --scope user easyflow ${mcpUrl} --header "Authorization: Bearer ${token}"`} />
        </div>
        <div>
          <span className="label">App Claude per desktop: claude_desktop_config.json (serve Node.js)</span>
          <CopyBox text={desktopConfig} multiline />
          <p className="mt-1 text-body-sm text-muted">
            In Claude: Impostazioni → Sviluppatore → Modifica configurazione, aggiungi il blocco «easyflow» dentro «mcpServers» e riavvia
            l'app.
          </p>
        </div>
      </div>
    </Modal>
  );
}

const EDGE_EXE = String.raw`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`;

type DisplayKey = {
  id: number;
  name: string;
  prefix: string;
  created_at: string;
  last_used_at?: string | null;
  created_by?: string | null;
  /** Configurazione propria dello schermo (JSON); null = quella predefinita. */
  display_config?: string | null;
  token?: string;
};

/** Impostazioni di un singolo schermo: parte dalla sua configurazione, o da quella predefinita se non ne ha una. */
function ScreenSettingsModal({ display, onClose, onSaved }: { display: DisplayKey; onClose: () => void; onSaved: () => void }) {
  const shared = parseDisplayConfig(useSettings().data?.display_config);
  const own = !!display.display_config;
  const save = useAction((config: string | null) => api.put(`/displays/${display.id}/config`, { config }));
  const put = (config: string | null, message: string) =>
    save.mutate(config, {
      onSuccess: () => {
        toast(message);
        onSaved();
        onClose();
      },
    });
  return (
    <Modal title={`Impostazioni di «${display.name}»`} onClose={onClose} width="max-w-4xl">
      <p className="mb-4 rounded-md bg-subtle px-3 py-2 text-body-sm text-subtle-fg">
        {own
          ? "Questo schermo ha impostazioni proprie: la configurazione predefinita non lo cambia più (tranne l'avviso, se qui è vuoto, e «Ricarica tutti»)."
          : "Ora questo schermo usa la configurazione predefinita. Salvando qui avrà impostazioni proprie."}
      </p>
      <DisplayConfigEditor
        saved={own ? parseDisplayConfig(display.display_config) : shared}
        scope="one"
        saving={save.isPending}
        error={save.error}
        onSave={(c) => put(JSON.stringify(c), `Impostazioni di «${display.name}» salvate: lo schermo le applica entro 30 secondi`)}
        extra={
          own && (
            <Button variant="ghost" disabled={save.isPending} onClick={() => put(null, `«${display.name}» torna alla configurazione predefinita`)}>
              Usa la configurazione predefinita
            </Button>
          )
        }
      />
    </Modal>
  );
}

/** Schermi in ufficio: accessi di sola lettura per la pagina /schermo, senza scadenza. */
function DisplaysCard() {
  const displays = useQuery({ queryKey: ["displays"], queryFn: () => api.get<DisplayKey[]>("/displays"), staleTime: 0, retry: false, meta: { network: true } });
  const [name, setName] = useState("");
  const [created, setCreated] = useState<DisplayKey | null>(null);
  const [editing, setEditing] = useState<DisplayKey | null>(null);
  const add = useAction(() => api.post<DisplayKey>("/displays", { name: name.trim() }));
  const del = useAction((id: number) => api.del(`/displays/${id}`));
  const list = displays.data ?? [];
  // La chiave va dopo «#»: il browser non la manda al server, quindi non finisce nei log.
  const link = (token: string) => `${serverUrl() || location.origin}/schermo#k=${token}`;

  return (
    <Card title="Schermi in ufficio" bodyClass="p-4 space-y-4">
      <p className="text-body-md">
        Un televisore o un monitor sempre acceso che mostra a rotazione la settimana del team, i lavori di oggi e gli scaduti, le prossime
        scadenze. Lo schermo può solo <strong>leggere</strong>: non modifica nulla e il suo accesso non scade. Se un dispositivo non serve più,
        revocalo da qui.
      </p>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          add.mutate(undefined, {
            onSuccess: (t) => {
              setCreated(t);
              setName("");
            },
          });
        }}
      >
        <Field label="Nuovo schermo" className="min-w-0 flex-1 sm:max-w-sm">
          <input className="input" placeholder="es. TV open space" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Button variant="primary" type="submit" disabled={!name.trim() || add.isPending}>
          <Monitor size={14} /> Crea collegamento
        </Button>
      </form>
      <ErrorBox error={add.error ?? del.error} />
      {displays.isError ? (
        <p className="text-body-sm text-muted">Gli schermi si gestiscono solo con il server raggiungibile.</p>
      ) : list.length === 0 ? (
        <p className="text-body-sm text-muted">{displays.isLoading ? "Caricamento…" : "Nessuno schermo collegato."}</p>
      ) : (
        <div className="overflow-x-auto rounded-md border border-line">
          <table className="w-full text-body-md">
            <thead className="border-b border-line bg-bg">
              <tr>
                <th className="th">Schermo</th>
                <th className="th">Impostazioni</th>
                <th className="th">Creato</th>
                <th className="th">Ultimo contatto</th>
                <th className="th" />
              </tr>
            </thead>
            <tbody>
              {list.map((d) => (
                <tr key={d.id} className="border-b border-line last:border-0">
                  <td className="td">
                    <div className="font-medium">{d.name}</div>
                    <div className="font-mono text-label-sm text-muted">{d.prefix}…</div>
                  </td>
                  <td className="td">
                    {d.display_config ? (
                      <Pill className="bg-primary-container text-on-primary-container">Proprie</Pill>
                    ) : (
                      <Pill className="bg-subtle text-subtle-fg">Predefinite</Pill>
                    )}
                  </td>
                  <td className="td text-muted">
                    {fmtDateTime(d.created_at)}
                    {d.created_by && <div className="text-label-sm">da {d.created_by}</div>}
                  </td>
                  <td className="td text-muted">
                    {d.last_used_at && Date.now() - new Date(d.last_used_at).getTime() < 12 * 60_000 && (
                      <span className="mr-1.5 inline-block h-2 w-2 rounded-full bg-success" title="Acceso: ha contattato il server negli ultimi minuti" />
                    )}
                    {d.last_used_at ? fmtAgo(d.last_used_at) : "mai"}
                  </td>
                  <td className="td text-right whitespace-nowrap">
                    <Button size="sm" variant="ghost" onClick={() => setEditing(d)}>
                      <SlidersHorizontal size={14} /> Impostazioni
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={async () => {
                        try {
                          await api.post(`/displays/${d.id}/reload`);
                          toast(`«${d.name}» si ricarica entro 30 secondi`);
                        } catch (e) {
                          toast(e instanceof Error ? e.message : String(e), { tone: "error" });
                        }
                      }}
                      title="Ricarica la pagina su questo schermo"
                    >
                      <RefreshCw size={14} /> Ricarica
                    </Button>
                    <Button
                      size="sm"
                      disabled={del.isPending}
                      onClick={async () => {
                        if (await ask({ title: `Revocare lo schermo «${d.name}»?`, message: "Smetterà subito di mostrare i dati.", confirmLabel: "Revoca", danger: true }))
                          del.mutate(d.id);
                      }}
                    >
                      <Trash2 size={14} /> Revoca
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-body-sm text-muted">
        L'accesso di uno schermo è legato all'amministratore che l'ha creato: se quella persona viene disattivata, lo schermo va ricollegato.
      </p>
      {editing && <ScreenSettingsModal display={editing} onClose={() => setEditing(null)} onSaved={() => void displays.refetch()} />}
      {created?.token && (
        <Modal
          title={`Schermo «${created.name}» creato`}
          onClose={() => setCreated(null)}
          width="max-w-2xl"
          footer={
            <Button variant="primary" onClick={() => setCreated(null)}>
              Ho copiato il collegamento
            </Button>
          }
        >
          <div className="space-y-4 text-body-md">
            <p className="rounded-md border border-warning bg-warning-bg p-3 text-warning-text">
              Copialo adesso: per sicurezza non verrà più mostrato. Chi ha questo collegamento vede tutti i lavori del team (senza poterli
              modificare).
            </p>
            <div>
              <span className="label">Collegamento da aprire sullo schermo</span>
              <CopyBox text={link(created.token)} />
            </div>
            <ol className="list-decimal space-y-1 pl-5 text-body-sm text-muted">
              <li>Sul PC collegato allo schermo apri il collegamento in Edge o Chrome: lo schermo si collega da solo.</li>
              <li>
                Per l'avvio automatico a tutto schermo crea un collegamento in «Esecuzione automatica» di Windows con questo comando (la
                modalità kiosk di Edge non conserva i dati alla chiusura, per questo il comando contiene il collegamento completo):
              </li>
            </ol>
            <CopyBox text={`"${EDGE_EXE}" --kiosk "${link(created.token)}" --edge-kiosk-type=fullscreen --no-first-run`} />
            <p className="text-body-sm text-muted">
              Pagine, durate, persone, tema e avvisi si gestiscono per tutti gli schermi da «Configurazione degli schermi», in queste
              impostazioni: lo schermo applica le modifiche da solo.
            </p>
          </div>
        </Modal>
      )}
    </Card>
  );
}

/** Tendina dei colori con l'anteprima del colore scelto. */
function ColorSelect({ value, onChange, disabled }: { value: string; onChange: (c: string) => void; disabled?: boolean }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5">
      <span className="h-3.5 w-3.5 shrink-0 rounded-full" style={{ backgroundColor: categoryColor(value).bar }} />
      <select className="input-sm w-32" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} aria-label="Colore">
        {Object.entries(CATEGORY_COLORS).map(([k, v]) => (
          <option key={k} value={k}>
            {v.label}
          </option>
        ))}
      </select>
    </span>
  );
}

/** Categorie dei lavori: aggiunta, nome, colore, ordine, archiviazione ed eliminazione. */
function CategoriesManager({ canManage }: { canManage: boolean }) {
  const cats = useCategories();
  const items = useItems("all").data ?? [];
  const usage = (key: string) => items.filter((i) => i.category === key).length;
  const [name, setName] = useState("");
  const [color, setColor] = useState("blue");
  const add = useAction(() => api.post<CategoryDef>("/categories", { name: name.trim(), color }));
  const upd = useAction(({ id, ...body }: { id: number } & Partial<CategoryDef>) => api.patch<CategoryDef>(`/categories/${id}`, body));
  const del = useAction((id: number) => api.del(`/categories/${id}`));

  const move = async (index: number, dir: -1 | 1) => {
    const list = [...cats.all];
    const j = index + dir;
    if (j < 0 || j >= list.length) return;
    [list[index], list[j]] = [list[j], list[index]];
    for (const [i, c] of list.entries()) if (c.position !== i + 1) await upd.mutateAsync({ id: c.id, position: i + 1 });
  };

  return (
    <div>
      <ul className="divide-y divide-line rounded-md border border-line">
        {cats.all.map((c, i) => {
          const n = usage(c.key);
          return (
            <li key={c.id} className={c.archived ? "flex items-center gap-2 bg-bg px-2 py-1.5 opacity-70" : "flex items-center gap-2 px-2 py-1.5"}>
              {canManage ? (
                <>
                  <ColorSelect value={c.color} onChange={(color) => upd.mutate({ id: c.id, color })} />
                  <input
                    key={c.name}
                    className="input-sm min-w-40 flex-1"
                    defaultValue={c.name}
                    aria-label="Nome categoria"
                    onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== c.name && upd.mutate({ id: c.id, name: e.target.value.trim() })}
                    onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                  />
                </>
              ) : (
                <span className="flex-1">
                  <CategoryBadge c={c.key} />
                </span>
              )}
              <span className="w-20 shrink-0 text-right text-body-sm text-muted tabular-nums" title="Lavori con questa categoria">
                {n} lavori
              </span>
              {c.archived && <Pill className="bg-subtle text-subtle-fg">Archiviata</Pill>}
              {canManage && (
                <span className="flex shrink-0 items-center">
                  <Button size="sm" variant="ghost" title="Sposta su" disabled={i === 0 || upd.isPending} onClick={() => void move(i, -1)}>
                    <ArrowUp size={14} />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    title="Sposta giù"
                    disabled={i === cats.all.length - 1 || upd.isPending}
                    onClick={() => void move(i, 1)}
                  >
                    <ArrowDown size={14} />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    title={c.archived ? "Ripristina: torna selezionabile nei nuovi lavori" : "Archivia: non più selezionabile, i lavori esistenti la mantengono"}
                    onClick={() => upd.mutate({ id: c.id, archived: !c.archived })}
                  >
                    {c.archived ? <ArchiveRestore size={14} /> : <Archive size={14} />}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    title={n > 0 ? "Usata da alcuni lavori: puoi solo archiviarla" : "Elimina"}
                    disabled={n > 0}
                    onClick={async () => (await ask({ title: `Eliminare la categoria «${c.name}»?`, confirmLabel: "Elimina", danger: true })) && del.mutate(c.id)}
                  >
                    <Trash2 size={14} />
                  </Button>
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {canManage ? (
        <form
          className="mt-3 flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) add.mutate(undefined, { onSuccess: () => setName("") });
          }}
        >
          <ColorSelect value={color} onChange={setColor} />
          <input className="input-sm min-w-40 flex-1 sm:max-w-80" placeholder="Nuova categoria" value={name} onChange={(e) => setName(e.target.value)} />
          <Button size="sm" disabled={!name.trim() || add.isPending}>
            <Plus size={14} /> Aggiungi
          </Button>
        </form>
      ) : (
        <p className="mt-2 text-body-sm text-muted">Le categorie le gestiscono amministratori e pianificatori.</p>
      )}
      <p className="mt-2 text-label-sm text-muted">
        Archiviare una categoria la toglie dalla scelta per i nuovi lavori senza toccare quelli esistenti. Si possono eliminare solo le
        categorie non usate. Le modifiche richiedono la connessione al server.
      </p>
      <ErrorBox error={add.error ?? upd.error ?? del.error} />
    </div>
  );
}
