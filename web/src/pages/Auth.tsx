import { useState, type ReactNode } from "react";
import { Download, Server, WifiOff } from "lucide-react";
import { Logo } from "../components/Logo";
import { VpnRetry } from "../components/Vpn";
import { ApiError } from "../lib/api";
import { DESKTOP_DOWNLOAD_PATH, isDesktop, normalizeServer, serverLabel, serverUrl, setServerUrl } from "../lib/config";
import { initSession, login, resetForServerChange, setup } from "../lib/local/sync";
import { Button, ErrorBox, Field } from "../components/ui";

function Shell({ title, subtitle, children }: { title: string; subtitle: string; children: ReactNode }) {
  return (
    <div className="flex min-h-full items-center justify-center bg-bg p-6">
      <div className="w-full max-w-md">
        <div className="mb-6 flex items-center justify-center gap-2">
          <Logo size={36} />
          <span className="text-headline-md font-semibold">EasyFlow</span>
        </div>
        <div className="card p-6 shadow-sm">
          <h1 className="text-headline-md font-semibold">{title}</h1>
          <p className="mt-1 mb-5 text-body-md text-muted">{subtitle}</p>
          {children}
        </div>
      </div>
    </div>
  );
}

/** Server a cui è collegata l'app desktop, con la possibilità di cambiarlo. */
function ServerLine() {
  if (!isDesktop) return null;
  return (
    <p className="mt-4 flex items-center justify-center gap-1.5 text-body-sm text-muted">
      <Server size={14} /> {serverLabel()} ·
      <button type="button" className="text-primary hover:underline" onClick={() => void changeServer()}>
        cambia server
      </button>
    </p>
  );
}

/** Nel browser e nella PWA: collegamento all'installer dell'app per Windows. */
function DesktopDownloadLine() {
  if (isDesktop) return null;
  return (
    <p className="mt-4 text-center text-body-sm">
      <a href={DESKTOP_DOWNLOAD_PATH} className="inline-flex items-center gap-1.5 text-primary hover:underline">
        <Download size={14} /> Scarica l'app per Windows
      </a>
    </p>
  );
}

export async function changeServer() {
  setServerUrl(null);
  await resetForServerChange();
  await initSession();
}

export function Login({ expired = false }: { expired?: boolean }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(email, password);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 401 ? new Error("Email o password non corretti") : err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell
      title={expired ? "Sessione scaduta" : "Accedi"}
      subtitle={
        expired
          ? "Accedi di nuovo per riprendere la sincronizzazione: le modifiche fatte su questo dispositivo non vanno perse."
          : "Entra nel workspace del tuo team."
      }
    >
      <form onSubmit={submit} className="space-y-4">
        <Field label="Email">
          <input className="input" type="email" autoFocus autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label="Password">
          <input
            className="input"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        <ErrorBox error={error} />
        <Button variant="primary" className="w-full" disabled={busy || !email || !password}>
          Accedi
        </Button>
        <p className="text-center text-body-sm text-muted">Password dimenticata? Chiedi all'amministratore di reimpostarla.</p>
      </form>
      <ServerLine />
      <DesktopDownloadLine />
    </Shell>
  );
}

export function Setup() {
  const [f, setF] = useState({ name: "", email: "", password: "", confirm: "", title: "", team_name: "IT Ops", demo: true });
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f, v: string | boolean) => setF((s) => ({ ...s, [k]: v }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (f.password !== f.confirm) return setError(new Error("Le due password non coincidono"));
    setBusy(true);
    setError(null);
    try {
      await setup(f);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell title="Configura il workspace" subtitle="Primo avvio: crea l'account amministratore del team.">
      <form onSubmit={submit} className="form-grid">
        <Field label="Nome e cognome" className="col-span-2">
          <input className="input" autoFocus value={f.name} onChange={(e) => set("name", e.target.value)} />
        </Field>
        <Field label="Email" className="col-span-2">
          <input className="input" type="email" autoComplete="username" value={f.email} onChange={(e) => set("email", e.target.value)} />
        </Field>
        <Field label="Password (min. 8 caratteri)">
          <input className="input" type="password" autoComplete="new-password" value={f.password} onChange={(e) => set("password", e.target.value)} />
        </Field>
        <Field label="Ripeti password">
          <input className="input" type="password" autoComplete="new-password" value={f.confirm} onChange={(e) => set("confirm", e.target.value)} />
        </Field>
        <Field label="Ruolo nel team">
          <input className="input" placeholder="es. Responsabile IT" value={f.title} onChange={(e) => set("title", e.target.value)} />
        </Field>
        <Field label="Nome del team">
          <input className="input" value={f.team_name} onChange={(e) => set("team_name", e.target.value)} />
        </Field>
        <label className="col-span-2 flex items-start gap-2 rounded-md border border-line bg-bg p-3 text-body-md">
          <input type="checkbox" className="mt-0.5" checked={f.demo} onChange={(e) => set("demo", e.target.checked)} />
          <span>
            <span className="font-medium">Carica dati di esempio</span>
            <span className="block text-body-sm text-muted">4 colleghi, 2 clienti, 4 progetti e una trentina di lavori per provare l'app.</span>
          </span>
        </label>
        <div className="col-span-2 space-y-3">
          <ErrorBox error={error} />
          <Button variant="primary" className="w-full" disabled={busy || !f.name || !f.email || f.password.length < 8}>
            Crea workspace
          </Button>
        </div>
      </form>
    </Shell>
  );
}

/** App desktop, primo avvio: indirizzo della VPS su cui gira EasyFlow. */
export function ConnectServer() {
  const [url, setUrl] = useState(serverUrl() ?? "");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const target = normalizeServer(url);
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`${target}/api/setup`, { cache: "no-store" }).catch(() => {
        throw new Error("Server non raggiungibile: controlla l'indirizzo e la connessione.");
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || typeof data?.needs_setup !== "boolean") throw new Error("A questo indirizzo non risponde un server EasyFlow.");
      await resetForServerChange();
      setServerUrl(target);
      await initSession();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell title="Collega il server" subtitle="Indica l'indirizzo della VPS su cui è installato EasyFlow. I dati restano anche sul PC per lavorare offline.">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Indirizzo del server">
          <input className="input" autoFocus placeholder="https://easyflow.example.com" value={url} onChange={(e) => setUrl(e.target.value)} />
        </Field>
        <ErrorBox error={error} />
        <Button variant="primary" className="w-full" disabled={busy || !url.trim()}>
          {busy ? "Verifica in corso…" : "Collega"}
        </Button>
      </form>
    </Shell>
  );
}

/** Nessun dato locale e server irraggiungibile: al primo accesso serve la connessione. */
export function Unreachable({ onRetry }: { onRetry: () => void }) {
  return (
    <Shell title="Server non raggiungibile" subtitle={`Non riesco a contattare ${serverLabel()}.`}>
      <div className="space-y-4">
        <div className="flex items-start gap-3 rounded-md border border-line bg-bg p-3 text-body-md">
          <WifiOff size={18} className="mt-0.5 shrink-0 text-muted" />
          <span>Il primo accesso richiede la connessione. Dopo, EasyFlow funziona anche offline e si sincronizza da solo quando la rete torna.</span>
        </div>
        <Button variant="primary" className="w-full" onClick={onRetry}>
          Riprova
        </Button>
        <VpnRetry />
      </div>
      <ServerLine />
    </Shell>
  );
}
