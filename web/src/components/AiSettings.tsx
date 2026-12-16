// Impostazioni → Assistente: tutto personale. Motore (Claude Code o Antigravity con il proprio account, sul PC o sul
// server; oppure una chiave API di Claude), modalità, modello, efficienza, fonti, giornata consigliata e pagina iniziale.

import { useEffect, useState } from "react";
import { Bot, CloudOff, KeyRound, ListChecks, Sparkles } from "lucide-react";
import { useMe } from "../lib/hooks";
import { isDesktop, isInstalledPwa } from "../lib/config";
import { ask } from "./confirm";
import {
  CLAUDE_CODE_MODELS,
  ENGINES,
  EFFORTS,
  MODELS,
  MODES,
  SOURCES,
  type AiEngine,
  aiKeyError,
  deviceKey,
  setDeviceKey,
  useAi,
  useAiActions,
  type AiPrefs,
} from "../lib/ai/prefs";
import { toast } from "./toast";
import { net } from "../lib/local/sync";
import { useRecheckAi } from "../lib/ai/configured";
import { Button, Card, ChoiceChips, ErrorBox, Field, Loading, Modal, cx } from "./ui";
import { Link } from "react-router";

export function AiSettingsSection() {
  const me = useMe().data!;
  const ai = useAi(me.id);
  const act = useAiActions(me.id);
  const [prefs, setPrefs] = useState<AiPrefs | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (ai.data && !prefs) setPrefs(ai.data.prefs);
  }, [ai.data, prefs]);

  if (ai.isLoading && !ai.data) return <Loading />;
  if (!ai.data || !prefs) return <ErrorBox error={ai.error} />;
  const dirty = JSON.stringify(prefs) !== JSON.stringify(ai.data.prefs);
  const set = (p: Partial<AiPrefs>) => setPrefs({ ...prefs, ...p });

  const save = async () => {
    setSaving(true);
    try {
      await act.savePrefs(prefs);
      toast("Preferenze dell'assistente salvate");
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "error" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Card title="Come lavora" icon={Bot} tone="blue" bodyClass="p-4 space-y-5">
        <label className="flex items-center gap-2 text-body-md font-medium">
          <input type="checkbox" checked={prefs.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
          Assistente acceso
        </label>
        <div className="space-y-2">
          <p className="text-label-md font-medium">Modalità</p>
          <ChoiceChips
            label="Modalità"
            value={prefs.mode}
            onChange={(mode) => set({ mode })}
            options={MODES.map((m) => ({ value: m.id, label: m.label }))}
          />
          <p className="text-body-sm text-muted">{MODES.find((m) => m.id === prefs.mode)?.hint}</p>
        </div>
        <div className="space-y-2">
          <p className="text-label-md font-medium">Motore</p>
          <ChoiceChips
            label="Motore"
            value={prefs.engine}
            onChange={(engine) => set({ engine, cli_model: engine === prefs.engine ? prefs.cli_model : "" })}
            options={ENGINES.map((m) => ({ value: m.id, label: m.label }))}
          />
          <p className="text-body-sm text-muted">{ENGINES.find((m) => m.id === prefs.engine)?.hint}</p>
          {prefs.engine !== "api" && <ServerAccount engine={prefs.engine} />}
          {prefs.engine !== "api" && isDesktop && <EngineStatus engine={prefs.engine} />}
        </div>
        <div className="space-y-2">
          <p className="text-label-md font-medium">Modello</p>
          {prefs.engine === "api" ? (
            <>
              <ChoiceChips
                label="Modello"
                value={prefs.model}
                onChange={(model) => set({ model })}
                options={MODELS.map((m) => ({ value: m.id, label: m.label }))}
              />
              <p className="text-body-sm text-muted">{MODELS.find((m) => m.id === prefs.model)?.hint}</p>
            </>
          ) : prefs.engine === "claude_code" ? (
            <ChoiceChips
              label="Modello"
              value={CLAUDE_CODE_MODELS.some((m) => m.id === prefs.cli_model) ? prefs.cli_model : ""}
              onChange={(cli_model) => set({ cli_model })}
              options={CLAUDE_CODE_MODELS.map((m) => ({ value: m.id, label: m.label }))}
            />
          ) : (
            <AgyModel value={prefs.cli_model} onChange={(cli_model) => set({ cli_model })} />
          )}
        </div>
        <div className="space-y-2">
          <p className="text-label-md font-medium">Efficienza</p>
          <ChoiceChips
            label="Efficienza"
            value={prefs.effort}
            onChange={(effort) => set({ effort })}
            options={EFFORTS.map((m) => ({ value: m.id, label: m.label }))}
          />
          <p className="text-body-sm text-muted">
            {EFFORTS.find((m) => m.id === prefs.effort)?.hint}. Più cura vuol dire risposte più lente e più costose.
          </p>
        </div>
      </Card>

      {prefs.engine === "api" && <KeyCard />}

      <Card title="Cosa può leggere" icon={ListChecks} tone="teal" bodyClass="p-4 space-y-3">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {SOURCES.map((s) => (
            <label key={s.id} className="flex items-center gap-2 text-body-md">
              <input
                type="checkbox"
                checked={prefs.sources[s.id]}
                onChange={(e) => set({ sources: { ...prefs.sources, [s.id]: e.target.checked } })}
              />
              {s.label}
            </label>
          ))}
        </div>
        <p className="text-body-sm text-muted">
          Ticket, calendario, email e To Do arrivano dai tuoi collegamenti (Zammad e Microsoft 365). Le email si leggono solo se
          l'amministratore ha attivato la lettura della posta in Integrazioni. I dati vanno a Claude solo quando l'assistente li usa per
          risponderti.
        </p>
      </Card>

      <Card title="Il cuore di EasyFlow" icon={Sparkles} tone="violet" bodyClass="p-4 space-y-3">
        <label className="flex items-start gap-2 text-body-md">
          <input className="mt-1" type="checkbox" checked={prefs.plan} onChange={(e) => set({ plan: e.target.checked })} />
          <span>
            <span className="font-medium">Consigliami la giornata</span>
            <span className="block text-body-sm text-muted">
              Alla prima apertura del giorno prepara il piano da lavori, ticket, calendario, email e To Do (una volta al giorno su ogni
              dispositivo; si rigenera a richiesta).
            </span>
          </span>
        </label>
        <label className="flex items-start gap-2 text-body-md">
          <input className="mt-1" type="checkbox" checked={prefs.home} onChange={(e) => set({ home: e.target.checked })} />
          <span>
            <span className="font-medium">L'assistente è la mia pagina iniziale</span>
            <span className="block text-body-sm text-muted">
              Aprendo EasyFlow trovi il piano della giornata e la chat; «Oggi» resta nel menu.
            </span>
          </span>
        </label>
        <Field label="Cosa deve sapere di te">
          <textarea
            className="input min-h-24"
            maxLength={2000}
            value={prefs.about}
            onChange={(e) => set({ about: e.target.value })}
            placeholder="Es.: seguo i clienti del nord; il lunedì mattina riunione 9-10; preferisco le attività lunghe al mattino."
          />
        </Field>
      </Card>

      <div className="sticky bottom-3 flex justify-end">
        <Button variant="primary" onClick={() => void save()} disabled={!dirty || saving}>
          {saving ? "Salvo…" : "Salva le preferenze"}
        </Button>
      </div>
    </>
  );
}

interface ServerEngines {
  available: boolean;
  claude_code: boolean;
  agy: boolean;
  agy_login: { url: string; waiting: boolean; error: string | null } | null;
}

/** L'account della persona per il motore sul server (browser, telefono, e app desktop senza il programma). */
function ServerAccount({ engine }: { engine: AiEngine }) {
  const [st, setSt] = useState<ServerEngines | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState("");
  const [code, setCode] = useState("");
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () =>
    net<ServerEngines>("GET", "/ai/server-engines").then(
      (r) => {
        setSt(r);
        setError(null);
        return r;
      },
      (e) => {
        setError(e instanceof Error ? e.message : String(e));
        return null;
      },
    );
  useEffect(() => {
    void load();
  }, []);
  // Mentre Google conferma l'accesso di Antigravity: controlla finché il collegamento è salvato o fallito.
  useEffect(() => {
    if (!st?.agy_login?.waiting) return;
    const t = setInterval(() => void load(), 2500);
    return () => clearInterval(t);
  }, [st?.agy_login?.waiting]);
  const recheck = useRecheckAi();
  const run = async (f: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    try {
      await f();
      if (ok) toast(ok);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "error" });
    } finally {
      setBusy(false);
      void load();
      recheck();
    }
  };
  const where = isDesktop ? "Sul server (browser, telefono, e PC senza il programma)" : "Sul server";
  if (error)
    return (
      <p className="rounded-md bg-warning-bg px-3 py-2 text-body-sm text-warning-text">
        {where}: {error}
      </p>
    );
  if (!st) return <p className="text-body-sm text-muted">Controllo il server…</p>;
  if (!st.available)
    return (
      <p className="rounded-md bg-warning-bg px-3 py-2 text-body-sm text-warning-text">
        {where}: i motori non sono ancora attivi su questo server (manca il contenitore dell'agente). L'amministratore lo aggiunge come
        spiegato in deploy/NUOVA-VPS.md.
      </p>
    );
  const linked = engine === "claude_code" ? st.claude_code : st.agy;
  return (
    <div className="space-y-2 rounded-md border border-line p-3 text-body-sm">
      <p className="font-medium">{where}</p>
      {linked ? (
        <p className="flex flex-wrap items-center gap-2">
          <span className="rounded-full bg-success-bg px-2.5 py-0.5 text-label-md text-success-text">
            {engine === "claude_code" ? "Claude Code collegato" : "Antigravity collegato"}
          </span>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void run(() => net("DELETE", `/ai/server-engines/${engine}`), "Account tolto dal server")}
          >
            Togli
          </Button>
        </p>
      ) : engine === "claude_code" ? (
        <>
          <p className="text-muted">
            Sul tuo PC apri un terminale e scrivi <span className="font-mono">claude setup-token</span>: accedi con il tuo account Claude e
            incolla qui il codice che stampa. Resta cifrato sul server e vale solo per te.
          </p>
          <ClaudeInstallHelp />
          <div className="flex flex-wrap gap-2">
            <input
              className="input min-w-0 flex-1 font-mono"
              type="password"
              autoComplete="off"
              placeholder="Codice di claude setup-token"
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
            <Button
              variant="primary"
              disabled={busy || !token.trim()}
              onClick={() =>
                void run(async () => {
                  await net("PUT", "/ai/server-engines/claude_code", { token: token.trim() });
                  setToken("");
                }, "Claude Code collegato")
              }
            >
              Collega
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="text-muted">
            Premi «Collega»: si apre l'accesso di Google; quando hai finito, Google mostra un codice da incollare qui. L'accesso resta
            cifrato sul server e vale solo per te.
          </p>
          {st.agy_login?.error && <p className="text-danger-text">{st.agy_login.error}</p>}
          {st.agy_login?.waiting ? (
            <p className="text-muted">Collegamento in corso…</p>
          ) : link || st.agy_login?.url ? (
            <div className="space-y-2">
              <a className="link break-all" href={link ?? st.agy_login?.url} target="_blank" rel="noreferrer">
                Apri l'accesso di Google
              </a>
              <div className="flex flex-wrap gap-2">
                <input
                  className="input min-w-0 flex-1 font-mono"
                  autoComplete="off"
                  placeholder="Codice mostrato da Google"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                />
                <Button
                  variant="primary"
                  disabled={busy || !code.trim()}
                  onClick={() =>
                    void run(async () => {
                      await net("POST", "/ai/server-engines/agy/code", { code: code.trim() });
                      setCode("");
                    })
                  }
                >
                  Conferma
                </Button>
              </div>
            </div>
          ) : (
            <Button
              variant="primary"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const r = await net<{ url: string }>("POST", "/ai/server-engines/agy/login");
                  setLink(r.url);
                  window.open(r.url, "_blank", "noopener");
                })
              }
            >
              Collega Antigravity
            </Button>
          )}
        </>
      )}
    </div>
  );
}

interface Engines {
  claude: string | null;
  agy: string | null;
  agy_linked: boolean;
}

/** Il motore del PC c'è? Per Antigravity, EasyFlow è tra i suoi server MCP? */
function EngineStatus({ engine }: { engine: AiEngine }) {
  const [e, setE] = useState<Engines | null>(null);
  const [busy, setBusy] = useState(false);
  const recheck = useRecheckAi();
  const load = async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    setE(await invoke<Engines>("ai_engines"));
    recheck();
  };
  useEffect(() => {
    void load();
  }, []);
  if (!e) return <p className="text-body-sm text-muted">Cerco il programma su questo PC…</p>;
  const path = engine === "claude_code" ? e.claude : e.agy;
  if (!path) {
    return (
      <div className="space-y-2 rounded-md border border-line p-3 text-body-sm text-muted">
        <p>
          Sul PC: {engine === "claude_code" ? "Claude Code" : "Antigravity (agy)"} non è installato, quindi l'assistente usa quello sul
          server. Installandolo funziona anche a server spento.
        </p>
        {engine === "claude_code" && <ClaudeInstallHelp open />}
        <Button size="sm" onClick={() => void load()}>
          Ricontrolla
        </Button>
      </div>
    );
  }
  const link = async (install: boolean) => {
    if (
      install &&
      !(await ask({
        title: "Collegare EasyFlow ad Antigravity?",
        message:
          "Antigravity non ha un'opzione per un solo turno: EasyFlow si aggiunge ai suoi server MCP (~/.gemini/config/mcp_config.json, con «agy mcp add») dopo una copia datata del file. Lo vedranno anche le altre sessioni di agy su questo PC, con le stesse regole e conferme di EasyFlow.",
        confirmLabel: "Collega",
      }))
    )
      return;
    setBusy(true);
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const copy = await invoke<string>("ai_agy_link", { install });
      toast(install ? `EasyFlow collegato ad Antigravity${copy ? ` (copia: ${copy})` : ""}` : "EasyFlow tolto da Antigravity");
      await load();
    } catch (err) {
      toast(String(err), { tone: "error" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2 rounded-md border border-line p-3 text-body-sm">
      <p className="font-medium">Sul PC (anche a server spento)</p>
      <p>
        Trovato: <span className="font-mono text-muted">{path}</span>
      </p>
      {engine === "claude_code" ? (
        <p className="text-muted">Ogni turno parte con i soli strumenti di EasyFlow (niente file né comandi del PC).</p>
      ) : e.agy_linked ? (
        <p className="flex flex-wrap items-center gap-2">
          <span className="rounded-full bg-success-bg px-2.5 py-0.5 text-label-md text-success-text">EasyFlow collegato</span>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void link(false)}>
            Togli
          </Button>
        </p>
      ) : (
        <p className="flex flex-wrap items-center gap-2">
          <span className="text-warning-text">Antigravity non vede ancora i dati di EasyFlow.</span>
          <Button size="sm" variant="primary" disabled={busy} onClick={() => void link(true)}>
            Collega EasyFlow ad Antigravity
          </Button>
        </p>
      )}
    </div>
  );
}

/** Modello di Antigravity: quelli che elenca `agy models`, o il suo predefinito. */
export function AgyModel({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [list, setList] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!isDesktop) return;
    void import("@tauri-apps/api/core").then(({ invoke }) => invoke<string[]>("ai_agy_models").then(setList, (e) => setError(String(e))));
  }, []);
  return (
    <div className="space-y-1">
      <select className="input max-w-md" value={value} onChange={(e) => onChange(e.target.value)} aria-label="Modello di Antigravity">
        <option value="">Il suo predefinito</option>
        {(list ?? []).map((m) => (
          <option key={m} value={m}>
            {m}
          </option>
        ))}
        {value && !(list ?? []).includes(value) && <option value={value}>{value}</option>}
      </select>
      {error && <p className="text-body-sm text-muted">{error}</p>}
    </div>
  );
}

function KeyCard() {
  const me = useMe().data!;
  const ai = useAi(me.id).data!;
  const act = useAiActions(me.id);
  const [key, setKey] = useState("");
  const [onDevice, setOnDevice] = useState(isDesktop || isInstalledPwa);
  const [busy, setBusy] = useState(false);
  const [hasDevice, setHasDevice] = useState(() => !!deviceKey(me.id));
  const err = key ? aiKeyError(key) : null;

  const save = async () => {
    setBusy(true);
    try {
      await act.saveKey(key);
      if (onDevice) setDeviceKey(me.id, key);
      setHasDevice(!!deviceKey(me.id));
      setKey("");
      toast("Chiave di Claude verificata e salvata");
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="La tua chiave di Claude" icon={KeyRound} tone="amber" bodyClass="p-4 space-y-4">
      <p className="text-body-md">
        L'assistente usa Claude con una <strong>chiave personale</strong>: creala su{" "}
        <a className="text-primary underline" href="https://platform.claude.com/settings/keys" target="_blank" rel="noreferrer">
          Claude Console → API keys
        </a>{" "}
        e incollala qui. I consumi si pagano a parte, sul tuo account di Claude. Il server la conserva cifrata e non la mostra mai più.
      </p>
      {ai.has_key && (
        <p className="flex flex-wrap items-center gap-2 text-body-md">
          <span className="rounded-full bg-success-bg px-2.5 py-0.5 text-label-md text-success-text">Chiave salvata</span>
          <span className="font-mono text-muted">sk-ant-…{ai.key_hint}</span>
          <Button
            size="sm"
            variant="danger"
            onClick={async () => {
              try {
                await act.deleteKey();
                setDeviceKey(me.id, null);
                setHasDevice(false);
                toast("Chiave tolta");
              } catch (e) {
                toast(e instanceof Error ? e.message : String(e), { tone: "error" });
              }
            }}
          >
            Togli
          </Button>
        </p>
      )}
      <div className="space-y-2">
        <div className="flex flex-wrap gap-2">
          <input
            className={cx("input min-w-0 flex-1 font-mono", err && "border-danger")}
            type="password"
            autoComplete="off"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder={ai.has_key ? "Nuova chiave (sostituisce quella salvata)" : "sk-ant-…"}
            aria-label="Chiave di Claude"
          />
          <Button variant="primary" onClick={() => void save()} disabled={!key || !!err || busy}>
            {busy ? "Verifico…" : "Verifica e salva"}
          </Button>
        </div>
        {err && <p className="text-body-sm text-danger">{err}</p>}
        <label className="flex items-start gap-2 text-body-sm">
          <input className="mt-0.5" type="checkbox" checked={onDevice} onChange={(e) => setOnDevice(e.target.checked)} />
          <span>Tienine una copia anche su questo dispositivo, per usare l'assistente quando il server EasyFlow è spento.</span>
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2 rounded-md border border-line p-3 text-body-sm">
        <CloudOff size={16} className="text-muted" />
        <span className="flex-1">
          {hasDevice
            ? "Su questo dispositivo c'è una copia della chiave: l'assistente funziona anche a server spento (serve internet)."
            : "Su questo dispositivo non c'è una copia della chiave: a server spento l'assistente non risponde."}
        </span>
        {hasDevice && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setDeviceKey(me.id, null);
              setHasDevice(false);
              toast("Copia della chiave tolta da questo dispositivo");
            }}
          >
            Togli da questo dispositivo
          </Button>
        )}
      </div>
    </Card>
  );
}

/** Scelta rapida dalla chat: modalità, modello ed efficienza, salvati subito; valgono dal messaggio successivo. */
export function AiQuickPrefs({ onClose }: { onClose: () => void }) {
  const me = useMe().data!;
  const ai = useAi(me.id);
  const act = useAiActions(me.id);
  const [prefs, setPrefs] = useState<AiPrefs | null>(ai.data?.prefs ?? null);
  const [saving, setSaving] = useState(false);
  if (!prefs) return null;

  const set = async (p: Partial<AiPrefs>) => {
    const before = prefs;
    const next = { ...prefs, ...p };
    setPrefs(next);
    setSaving(true);
    try {
      await act.savePrefs(next);
    } catch (e) {
      setPrefs(before);
      toast(e instanceof Error ? e.message : String(e), { tone: "error" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title="Modello ed efficienza"
      onClose={onClose}
      width="max-w-md"
      footer={
        <div className="flex w-full items-center gap-2">
          <Link to="/impostazioni?sezione=assistente" className="text-body-sm text-primary hover:underline" onClick={onClose}>
            Tutte le impostazioni
          </Link>
          <span className="flex-1" />
          <Button variant="primary" onClick={onClose} data-submit disabled={saving}>
            {saving ? "Salvo…" : "Fatto"}
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        <div className="space-y-2">
          <p className="text-label-md font-medium">Modello · {ENGINES.find((e) => e.id === prefs.engine)?.label}</p>
          {prefs.engine === "api" ? (
            <>
              <ChoiceChips
                label="Modello"
                value={prefs.model}
                onChange={(model) => void set({ model })}
                options={MODELS.map((m) => ({ value: m.id, label: m.label }))}
              />
              <p className="text-body-sm text-muted">{MODELS.find((m) => m.id === prefs.model)?.hint}</p>
            </>
          ) : prefs.engine === "claude_code" ? (
            <ChoiceChips
              label="Modello"
              value={CLAUDE_CODE_MODELS.some((m) => m.id === prefs.cli_model) ? prefs.cli_model : ""}
              onChange={(cli_model) => void set({ cli_model })}
              options={CLAUDE_CODE_MODELS.map((m) => ({ value: m.id, label: m.label }))}
            />
          ) : (
            <AgyModel value={prefs.cli_model} onChange={(cli_model) => void set({ cli_model })} />
          )}
        </div>
        <div className="space-y-2">
          <p className="text-label-md font-medium">Efficienza</p>
          <ChoiceChips
            label="Efficienza"
            value={prefs.effort}
            onChange={(effort) => void set({ effort })}
            options={EFFORTS.map((m) => ({ value: m.id, label: m.label }))}
          />
          <p className="text-body-sm text-muted">{EFFORTS.find((m) => m.id === prefs.effort)?.hint}</p>
        </div>
        <div className="space-y-2">
          <p className="text-label-md font-medium">Modalità</p>
          <ChoiceChips
            label="Modalità"
            value={prefs.mode}
            onChange={(mode) => void set({ mode })}
            options={MODES.map((m) => ({ value: m.id, label: m.label }))}
          />
          <p className="text-body-sm text-muted">{MODES.find((m) => m.id === prefs.mode)?.hint}</p>
        </div>
        <p className="text-body-sm text-muted">Le scelte si salvano subito e valgono dal prossimo messaggio.</p>
      </div>
    </Modal>
  );
}

/** Come installare Claude Code (il programma «claude») e fare l'accesso: serve sul PC e per «claude setup-token». */
function ClaudeInstallHelp({ open }: { open?: boolean }) {
  const cmd = (t: string) => (
    <code className="block rounded bg-subtle px-2 py-1 font-mono text-body-sm break-all text-fg select-all">{t}</code>
  );
  return (
    <details className="rounded-md bg-bg p-3 text-body-sm text-muted" open={open}>
      <summary className="cursor-pointer font-medium text-fg">Come installare Claude Code</summary>
      <ol className="mt-2 list-decimal space-y-2 pl-5">
        <li>Serve un abbonamento Claude (Pro o Max) oppure un account della Console di Anthropic: è con quello che l'assistente lavora.</li>
        <li>
          Su Windows conviene installare prima, se non c'è già, <span className="text-fg">Git per Windows</span> (git-scm.com): Claude Code
          lo usa per i comandi.
        </li>
        <li>
          Apri <span className="text-fg">PowerShell</span> (non serve come amministratore) e incolla:
          {cmd("irm https://claude.ai/install.ps1 | iex")}
          Su Mac o Linux, nel Terminale: {cmd("curl -fsSL https://claude.ai/install.sh | bash")}
        </li>
        <li>
          Chiudi e riapri il terminale, poi scrivi {cmd("claude")}
          La prima volta si apre il browser per accedere con il tuo account Claude. Finito l'accesso puoi chiudere con{" "}
          <span className="font-mono">/exit</span>.
        </li>
        <li>
          Controlla con {cmd("claude --version")}
          Poi torna qui: nell'app desktop premi «Ricontrolla» (se l'app era già aperta durante l'installazione, chiudila e riaprila); per
          usarlo dal server scrivi <span className="font-mono">claude setup-token</span> e incolla il codice qui sopra.
        </li>
      </ol>
    </details>
  );
}
