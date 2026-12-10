// Impostazioni → Assistente: tutto personale. Chiave di Claude (salvata cifrata sul server, e se vuoi anche su questo
// dispositivo per usarlo a server spento), modalità, modello, efficienza, fonti, giornata consigliata e pagina iniziale.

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
import { Button, Card, ChoiceChips, ErrorBox, Field, Loading, cx } from "./ui";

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
          {prefs.engine !== "api" && !isDesktop && (
            <p className="rounded-md bg-warning-bg px-3 py-2 text-body-sm text-warning-text">
              Claude Code e Antigravity girano solo nell'app desktop di EasyFlow: qui (browser o telefono) l'assistente usa la tua chiave di
              Claude, se l'hai inserita.
            </p>
          )}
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

      {prefs.engine === "api" ? (
        <KeyCard />
      ) : (
        <details className="card p-4 text-body-md">
          <summary className="cursor-pointer font-medium">Chiave di Claude per browser e telefono (facoltativa)</summary>
          <p className="mt-2 text-body-sm text-muted">
            Con {prefs.engine === "agy" ? "Antigravity" : "Claude Code"} la chiave non serve: usa il tuo abbonamento, dall'app desktop.
            Mettila solo se vuoi l'assistente anche nel browser o sul telefono, dove i programmi del PC non ci sono.
          </p>
          <div className="mt-3">
            <KeyCard />
          </div>
        </details>
      )}

      <Card title="Cosa può leggere" icon={ListChecks} tone="teal" bodyClass="p-4 space-y-3">
        <div className="grid gap-2 sm:grid-cols-2">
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
              Aprendo EasyFlow trovi il piano della giornata e la chat; la Dashboard resta nel menu.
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

interface Engines {
  claude: string | null;
  agy: string | null;
  agy_linked: boolean;
}

/** Il motore del PC c'è? Per Antigravity, EasyFlow è tra i suoi server MCP? */
function EngineStatus({ engine }: { engine: AiEngine }) {
  const [e, setE] = useState<Engines | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    setE(await invoke<Engines>("ai_engines"));
  };
  useEffect(() => {
    void load();
  }, []);
  if (!e) return <p className="text-body-sm text-muted">Cerco il motore su questo PC…</p>;
  const path = engine === "claude_code" ? e.claude : e.agy;
  if (!path) {
    return (
      <p className="rounded-md bg-warning-bg px-3 py-2 text-body-sm text-warning-text">
        {engine === "claude_code"
          ? "Claude Code non è installato su questo PC: installalo, apri un terminale, scrivi «claude» e fai il login."
          : "Antigravity (agy) non è installato su questo PC: installa la sua CLI, apri un terminale, scrivi «agy» e accedi con il tuo account Google."}
      </p>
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
function AgyModel({ value, onChange }: { value: string; onChange: (v: string) => void }) {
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
