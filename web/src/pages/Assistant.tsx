// «Assistente»: la chat con l'assistente di EasyFlow sui dati del team. Le conversazioni sono le stesse su web, PWA e
// app desktop (sul server, con la copia sul dispositivo per la VPS spenta) e si possono rinominare; la giornata
// consigliata si apre in una finestra dal pulsante in alto. Le modifiche passano dalle stesse regole dell'interfaccia e, in
// modalità «Chiede conferma», aspettano il sì. Si può dettare con il microfono accanto al campo.

import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import type Anthropic from "@anthropic-ai/sdk";
import {
  Bot,
  Brain,
  Check,
  ChevronDown,
  CloudOff,
  ImagePlus,
  MessageSquarePlus,
  PanelLeft,
  Pencil,
  Send,
  Settings2,
  Square,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import { useMe, useSettings } from "../lib/hooks";
import { DictateButton } from "../components/Dictate";
import { MAX_IMAGES, imageSrc, shrinkImage, type ChatImage } from "../lib/ai/images";
import { toast } from "../components/toast";
import { fmtAgo } from "../lib/dates";
import { EFFORTS, ENGINES, MODELS, MODES, aiReady, engineHere, useAi } from "../lib/ai/prefs";
import { TOOLS } from "../lib/ai/tools";
import {
  PLAN_PROMPT,
  deleteChat,
  errorText,
  loadChats,
  newConversation,
  renameChat,
  runTurn,
  saveChat,
  syncChats,
  type Conversation,
  type Route,
} from "../lib/ai/agent";
import { DayPlanButton } from "../components/DayPlan";
import { AiQuickPrefs } from "../components/AiSettings";
import { askText } from "../components/confirm";
import { Markdown } from "../components/Markdown";
import { ContextRing, PlanUsage, UsageLine } from "../components/ChatMeters";
import { lastUsage, usePlanLimits } from "../lib/ai/usage";
import { Button, Empty, Loading, Modal, cx } from "../components/ui";

const SUGGESTIONS = [
  "Cosa devo fare per primo oggi?",
  "Cosa è scaduto o in scadenza questa settimana in tutto il team?",
  "Chi è più carico nel team e cosa si potrebbe spostare?",
  "Quali ticket aspettano una mia risposta?",
];

interface Pending {
  label: string;
  resolve: (ok: boolean) => void;
}

export function AssistantPage() {
  const me = useMe().data!;
  const ai = useAi(me.id);
  const team = useSettings().data?.team_name ?? "";
  const [params, setParams] = useSearchParams();
  const [chats, setChats] = useState<Conversation[] | null>(null);
  const [conv, setConv] = useState<Conversation>(() => newConversation());
  const [text, setText] = useState("");
  const [images, setImages] = useState<ChatImage[]>([]);
  const filePick = useRef<HTMLInputElement>(null);
  const addImages = async (files: Iterable<Blob>) => {
    const list = [...files].filter((f) => f.type.startsWith("image/"));
    if (!list.length) return;
    const room = MAX_IMAGES - images.length;
    if (room <= 0 || list.length > room) toast(`Al massimo ${MAX_IMAGES} foto per messaggio.`, { tone: "error" });
    const added: ChatImage[] = [];
    for (const f of list.slice(0, Math.max(0, room))) {
      try {
        added.push(await shrinkImage(f));
      } catch (e) {
        toast(e instanceof Error ? e.message : String(e), { tone: "error" });
      }
    }
    if (added.length) setImages((cur) => [...cur, ...added].slice(0, MAX_IMAGES));
  };
  const [live, setLive] = useState("");
  const [thinking, setThinking] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [route, setRoute] = useState<Route | null>(null);
  const [side, setSide] = useState(false);
  const [quick, setQuick] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  // Telefono e tablet (dito): Invio va a capo e si invia con il pulsante.
  const coarse = useMemo(() => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches, []);
  // Il campo cresce con il testo, anche quando va a capo da solo.
  useEffect(() => {
    const t = input.current;
    if (!t) return;
    t.style.height = "auto";
    t.style.height = `${t.scrollHeight}px`;
  }, [text]);

  const busyRef = useRef(false);
  busyRef.current = busy;
  useEffect(() => {
    let first = true;
    // Subito quelle del dispositivo, poi allineate con il server (e di nuovo ogni minuto e tornando sulla pagina).
    const apply = (list: Conversation[]) => {
      setChats(list);
      const id = first ? params.get("chat") : null;
      if (id) {
        const found = list.find((c) => c.id === id);
        if (found) {
          setConv(found);
          first = false;
        }
      } else if (!busyRef.current) {
        // La conversazione aperta, se è cambiata altrove.
        setConv((cur) => list.find((c) => c.id === cur.id && c.updated > cur.updated) ?? cur);
      }
    };
    void loadChats(me.id).then(apply);
    const sync = () => {
      if (!busyRef.current) void syncChats(me.id).then(apply);
    };
    sync();
    const t = setInterval(sync, 60_000);
    const onVis = () => document.visibilityState === "visible" && sync();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVis);
    };
    // Solo all'apertura: poi la conversazione la sceglie la persona.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me.id]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [conv.messages.length, live, pending]);

  const state = ai.data;
  if (!state && ai.isLoading) return <Loading />;
  const ready = aiReady(state, me.id);

  const open = (c: Conversation) => {
    if (busy) return;
    setConv(c);
    setError(null);
    setSide(false);
    setParams(c.messages.length ? { chat: c.id } : {}, { replace: true });
  };

  const send = async (content: string, photos: ChatImage[] = []) => {
    const msg = content.trim();
    if ((!msg && !photos.length) || busy || !state) return;
    setText("");
    setImages([]);
    setError(null);
    setLive("");
    setThinking("");
    setBusy(true);
    const ctrl = new AbortController();
    abort.current = ctrl;
    let latest = conv;
    try {
      latest = await runTurn(
        conv,
        msg,
        { me, state, team },
        {
          signal: ctrl.signal,
          onRoute: setRoute,
          onText: (d) => setLive((t) => t + d),
          onThinking: (d) => setThinking((t) => t + d),
          onStep: (c) => {
            latest = c;
            setConv(c);
            setLive("");
            setThinking("");
          },
          confirm: (label) => new Promise<boolean>((resolve) => setPending({ label, resolve })),
        },
        photos,
      );
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
      setLive("");
      setThinking("");
      setPending(null);
      abort.current = null;
      setConv(latest);
      await saveChat(me.id, latest);
      setChats(await loadChats(me.id));
      void syncChats(me.id).then(setChats);
      setParams({ chat: latest.id }, { replace: true });
      input.current?.focus();
    }
  };

  const answer = (ok: boolean) => {
    pending?.resolve(ok);
    setPending(null);
  };

  const rename = async (c: Conversation) => {
    const title = await askText({ title: "Rinomina la conversazione", placeholder: c.title || "Titolo", confirmLabel: "Rinomina" });
    if (!title) return;
    const next = await renameChat(me.id, c, title);
    if (conv.id === c.id) setConv((cur) => ({ ...cur, title: next.title, updated: next.updated }));
    setChats(await loadChats(me.id));
  };

  const remove = async (id: string) => {
    await deleteChat(me.id, id);
    setChats(await loadChats(me.id));
    if (conv.id === id) open(newConversation());
  };

  const engine = state ? engineHere(state) : "api";
  const limits = usePlanLimits(me.id);
  const ctxUsage = lastUsage(conv.usage);
  const model =
    engine === "api"
      ? (MODELS.find((m) => m.id === state?.prefs.model)?.label ?? "")
      : `${ENGINES.find((e) => e.id === engine)?.label ?? ""}${state?.prefs.cli_model ? ` · ${state.prefs.cli_model}` : ""}`;
  const mode = MODES.find((m) => m.id === state?.prefs.mode)?.label ?? "";
  const effort = EFFORTS.find((e) => e.id === state?.prefs.effort)?.label ?? "";
  // Sul telefono la riga è stretta: solo modello ed efficienza.
  const shortModel =
    engine === "api" ? model.replace(/^Claude /, "") : state?.prefs.cli_model || (ENGINES.find((e) => e.id === engine)?.label ?? "");

  const list = (
    <aside className={cx("flex min-h-0 flex-col border-line md:border-r", side ? "flex" : "hidden md:flex")}>
      <div className="p-3">
        <Button variant="primary" className="w-full" onClick={() => open(newConversation())} disabled={busy}>
          <MessageSquarePlus size={16} /> Nuova conversazione
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {chats === null ? null : chats.length === 0 ? (
          <p className="px-2 py-4 text-body-sm text-muted">Le conversazioni sono le stesse su browser, telefono e app desktop.</p>
        ) : (
          chats.map((c) => (
            <div
              key={c.id}
              className={cx(
                "group flex items-center gap-1 rounded-md pr-1",
                c.id === conv.id ? "bg-primary-container text-on-primary-container" : "hover:bg-subtle",
              )}
            >
              <button className="min-w-0 flex-1 px-2.5 py-2 text-left" onClick={() => open(c)}>
                <span className="block truncate text-body-sm font-medium">{c.title || "Conversazione"}</span>
                <span className="block text-label-sm text-muted">{fmtAgo(c.updated)}</span>
              </button>
              <button
                className="rounded p-1 text-muted opacity-0 group-hover:opacity-100 hover:text-fg focus:opacity-100"
                onClick={() => void rename(c)}
                disabled={busy && c.id === conv.id}
                aria-label={`Rinomina «${c.title}»`}
                title="Rinomina"
              >
                <Pencil size={14} />
              </button>
              <button
                className="rounded p-1 text-muted opacity-0 group-hover:opacity-100 hover:text-danger focus:opacity-100"
                onClick={() => void remove(c.id)}
                aria-label={`Elimina «${c.title}»`}
              >
                <Trash2 size={14} />
              </button>
            </div>
          ))
        )}
      </div>
    </aside>
  );

  return (
    <div className="card -mx-2 flex h-[calc(100dvh-7.5rem)] min-h-[28rem] overflow-hidden md:mx-0 md:grid md:grid-cols-[240px_minmax(0,1fr)]">
      {list}
      <section className={cx("min-h-0 min-w-0 flex-1 flex-col", side ? "hidden md:flex" : "flex")}>
        <header className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
          <button className="rounded p-1 text-muted hover:bg-subtle md:hidden" onClick={() => setSide(true)} aria-label="Conversazioni">
            <PanelLeft size={18} />
          </button>
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary-container text-on-primary-container">
            <Bot size={18} />
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="flex min-w-0 items-center gap-1 text-title-md font-semibold">
              <span className="truncate">{conv.title || "Assistente"}</span>
              {conv.messages.length > 0 && !busy && (
                <button
                  className="shrink-0 rounded p-1 text-muted hover:bg-subtle hover:text-fg"
                  onClick={() => void rename(conv)}
                  aria-label="Rinomina la conversazione"
                  title="Rinomina"
                >
                  <Pencil size={14} />
                </button>
              )}
            </h1>
            {ready && (
              <p className="flex min-w-0 items-center text-label-sm text-muted">
                <button
                  type="button"
                  className="-mx-1 inline-flex min-w-0 items-center gap-0.5 rounded px-1 hover:bg-subtle hover:text-fg"
                  onClick={() => setQuick(true)}
                  title="Cambia modello ed efficienza"
                >
                  <span className="truncate sm:hidden">
                    {shortModel} · {effort.toLowerCase()}
                  </span>
                  <span className="hidden truncate sm:inline">
                    {model} · efficienza {effort.toLowerCase()} · {mode}
                  </span>
                  <ChevronDown size={12} className="shrink-0" />
                </button>
                {route === "device" && (
                  <span className="ml-2 inline-flex items-center gap-1 text-warning-text">
                    <CloudOff size={12} /> server spento: diretto a Claude
                  </span>
                )}
              </p>
            )}
          </div>
          <DayPlanButton onContinue={(c) => open(c)} />
          <Link
            to="/impostazioni?sezione=assistente"
            className="rounded p-1.5 text-muted hover:bg-subtle hover:text-fg"
            aria-label="Impostazioni dell'assistente"
            title="Impostazioni dell'assistente"
          >
            <Settings2 size={18} />
          </Link>
        </header>
        {quick && <AiQuickPrefs onClose={() => setQuick(false)} />}

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          {!ready ? (
            <Empty
              icon={<Bot size={40} />}
              title={state?.prefs.enabled === false ? "Assistente spento" : "Configura il tuo assistente"}
              action={
                <Link to="/impostazioni?sezione=assistente">
                  <Button variant="primary">Apri le impostazioni</Button>
                </Link>
              }
            >
              Scegli Claude Code o Antigravity e collega il tuo account (abbonamento Claude o account Google, nessuna chiave API).
              L'assistente legge lavori, ticket, calendario ed email, ti consiglia la giornata e, se vuoi, aggiorna i lavori per te.
            </Empty>
          ) : (
            <div className="mx-auto max-w-3xl space-y-4">
              {conv.messages.length === 0 && (
                <>
                  <div className="py-2">
                    <p className="mb-2 text-body-sm text-muted">Chiedi qualcosa, per esempio:</p>
                    <div className="flex flex-wrap gap-2">
                      {["Prepara la mia giornata", ...SUGGESTIONS].map((s) => (
                        <button
                          key={s}
                          onClick={() => void send(s === "Prepara la mia giornata" ? PLAN_PROMPT : s)}
                          className="rounded-full border border-line bg-surface px-3 py-1.5 text-body-sm text-subtle-fg hover:border-line-strong hover:bg-subtle hover:text-fg"
                        >
                          {s}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}
              <Transcript conv={conv} />
              {busy && (thinking || live) && (
                <div className="space-y-2">
                  {thinking && !live && <ThinkingLine text={thinking} live />}
                  {live && <Markdown text={live} className="text-fg" />}
                </div>
              )}
              {busy && !live && !thinking && !pending && <p className="animate-pulse text-body-sm text-muted">Sto lavorando…</p>}
              {pending && (
                <div className="rounded-lg border border-primary/40 bg-primary-container/40 p-3">
                  <p className="text-label-sm font-medium text-muted">L'assistente vuole fare questa modifica:</p>
                  <p className="mt-1 whitespace-pre-line text-body-md font-medium text-fg">{pending.label}</p>
                  <div className="mt-3 flex gap-2">
                    <Button variant="primary" size="sm" onClick={() => answer(true)} autoFocus>
                      <Check size={14} /> Conferma
                    </Button>
                    <Button size="sm" onClick={() => answer(false)}>
                      <X size={14} /> No
                    </Button>
                  </div>
                </div>
              )}
              {error && <p className="rounded-md bg-danger-bg px-3 py-2 text-body-sm text-danger">{error}</p>}
              <div ref={bottom} />
            </div>
          )}
        </div>

        {ready && (
          <form
            className="border-t border-line p-2 md:p-3"
            onSubmit={(e) => {
              e.preventDefault();
              void send(text, images);
            }}
          >
            {images.length > 0 && (
              <div className="mx-auto mb-2 flex max-w-3xl flex-wrap gap-2">
                {images.map((im, n) => (
                  <div key={n} className="relative">
                    <img src={imageSrc(im)} alt={`Foto ${n + 1}`} className="h-16 w-16 rounded-md border border-line object-cover" />
                    <button
                      type="button"
                      onClick={() => setImages((cur) => cur.filter((_, k) => k !== n))}
                      aria-label={`Togli la foto ${n + 1}`}
                      className="absolute -top-2 -right-2 rounded-full border border-line bg-surface p-0.5 text-muted shadow-sm hover:text-fg"
                    >
                      <X size={14} />
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div className="relative mx-auto max-w-3xl rounded-xl border border-line bg-surface transition-colors focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/15">
              <input
                ref={filePick}
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={(e) => {
                  const files = [...(e.target.files ?? [])];
                  e.target.value = "";
                  void addImages(files);
                }}
              />
              {/* Il campo si allarga con il testo (fino a metà schermo); 16px sul telefono, così iOS non ingrandisce la pagina. */}
              <textarea
                ref={input}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  // Sul telefono Invio va a capo: si invia con il pulsante.
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && !coarse) {
                    e.preventDefault();
                    void send(text, images);
                  }
                }}
                onPaste={(e) => {
                  const files = [...e.clipboardData.files].filter((f) => f.type.startsWith("image/"));
                  if (files.length) {
                    e.preventDefault();
                    void addImages(files);
                  }
                }}
                rows={2}
                placeholder={
                  coarse ? "Scrivi all'assistente…" : "Scrivi all'assistente… (Invio per inviare, Maiusc+Invio per andare a capo)"
                }
                className="block max-h-[45dvh] min-h-[4.5rem] w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-base text-fg outline-none placeholder:text-muted md:min-h-[3.25rem] md:text-body-md"
                disabled={busy}
                aria-label="Messaggio per l'assistente"
              />
              <div className="flex items-center gap-1 px-1.5 pb-1.5">
                <Button
                  type="button"
                  variant="ghost"
                  className="h-9 w-9 !px-0"
                  onClick={() => filePick.current?.click()}
                  disabled={busy || images.length >= MAX_IMAGES}
                  aria-label="Allega una foto"
                  title="Allega una foto (anche con Ctrl+V)"
                >
                  <ImagePlus size={18} />
                </Button>
                <DictateButton value={text} onText={setText} disabled={busy} variant="ghost" />
                {engine === "claude_code" && ctxUsage && (
                  <ContextRing u={ctxUsage} onNew={busy ? undefined : () => open(newConversation())} />
                )}
                <div className="flex-1" />
                {engine === "claude_code" && limits && <PlanUsage limits={limits} />}
                {busy ? (
                  <Button type="button" className="h-9 w-9 !px-0" onClick={() => abort.current?.abort()} aria-label="Ferma">
                    <Square size={16} />
                  </Button>
                ) : (
                  <Button
                    type="submit"
                    variant="primary"
                    className="h-9 w-9 !px-0"
                    disabled={!text.trim() && !images.length}
                    aria-label="Invia"
                  >
                    <Send size={16} />
                  </Button>
                )}
              </div>
            </div>
          </form>
        )}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- conversazione

type Block = Anthropic.Beta.BetaContentBlockParam;

const TOOL_LABEL = Object.fromEntries(TOOLS.map((t) => [t.name, t])) as Record<string, (typeof TOOLS)[number]>;

/** Messaggio della persona con le foto: le miniature (clic = a tutta grandezza in una nuova scheda) e il testo. */
function UserBlocks({ blocks }: { blocks: Block[] }) {
  const [open, setOpen] = useState<ChatImage | null>(null);
  const photos = blocks.flatMap((b) =>
    b.type === "image" && b.source.type === "base64" ? [{ media_type: b.source.media_type, data: b.source.data }] : [],
  );
  const text = blocks
    .flatMap((b) => (b.type === "text" ? [b.text] : []))
    .join("")
    .trim();
  return (
    <>
      <span className="mb-1 flex flex-wrap justify-end gap-1.5">
        {photos.map((p, n) => (
          <button key={n} type="button" onClick={() => setOpen(p)} aria-label={`Apri la foto ${n + 1}`}>
            <img src={imageSrc(p)} alt={`Foto ${n + 1}`} className="max-h-40 max-w-48 rounded-lg object-cover" />
          </button>
        ))}
      </span>
      {text && text !== "Guarda la foto." && <span className="block">{text}</span>}
      {open && (
        <Modal title="Foto" onClose={() => setOpen(null)} width="max-w-4xl">
          <img src={imageSrc(open)} alt="Foto allegata" className="mx-auto max-h-[75vh] rounded-md" />
        </Modal>
      )}
    </>
  );
}

export function Transcript({ conv }: { conv: Conversation }) {
  const rows = useMemo(() => {
    const out: { key: string; role: "user" | "assistant"; blocks: Block[] | string; at?: number }[] = [];
    conv.messages.forEach((m, i) => {
      if (m.role === "user") {
        if (typeof m.content === "string") out.push({ key: `u${i}`, role: "user", blocks: m.content });
        // Con le foto: immagini e testo (i risultati degli strumenti, anche loro della persona, non si mostrano).
        else if (m.content.some((b) => b.type === "image")) out.push({ key: `u${i}`, role: "user", blocks: m.content as Block[] });
        return;
      }
      out.push({ key: `a${i}`, role: "assistant", blocks: m.content as Block[], at: i });
    });
    return out;
  }, [conv.messages]);

  return (
    <>
      {rows.map((r) =>
        r.role === "user" ? (
          <div key={r.key} className="flex justify-end">
            <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-primary-container px-3.5 py-2 text-body-md whitespace-pre-wrap text-on-primary-container">
              {typeof r.blocks === "string" ? (
                r.blocks === PLAN_PROMPT ? (
                  "Prepara la mia giornata"
                ) : (
                  r.blocks
                )
              ) : (
                <UserBlocks blocks={r.blocks} />
              )}
            </div>
          </div>
        ) : (
          <div key={r.key} className="space-y-2">
            {(r.blocks as Block[]).map((b, j) => {
              if (b.type === "text") return b.text.trim() ? <Markdown key={j} text={b.text} className="text-fg" /> : null;
              if (b.type === "thinking") return b.thinking.trim() ? <ThinkingLine key={j} text={b.thinking} /> : null;
              if (b.type === "tool_use") {
                const t = TOOL_LABEL[b.name];
                const act = conv.actions[b.id];
                if (!t?.write && !act) {
                  return (
                    <p key={j} className="flex items-center gap-1.5 text-label-sm text-muted">
                      <Wrench size={12} /> {t ? t.describe(b.input as Record<string, unknown>, { me: null as never }) : b.name}
                    </p>
                  );
                }
                if (!act) {
                  return (
                    <p key={j} className="flex items-center gap-1.5 text-label-sm text-muted">
                      <Wrench size={12} /> In attesa di conferma
                    </p>
                  );
                }
                const tone =
                  act.outcome === "done"
                    ? "border-success/40 bg-success-bg text-success-text"
                    : act.outcome === "refused"
                      ? "border-line bg-subtle text-muted"
                      : "border-danger/40 bg-danger-bg text-danger";
                return (
                  <div key={j} className={cx("rounded-md border px-3 py-2 text-body-sm", tone)}>
                    <span className="font-medium">
                      {act?.outcome === "done" ? "Fatto: " : act?.outcome === "refused" ? "Non fatto (rifiutato): " : "Non riuscito: "}
                    </span>
                    {act?.label ?? b.name}
                    {act?.outcome === "error" && act.detail && <span className="block text-label-sm opacity-80">{act.detail}</span>}
                  </div>
                );
              }
              return null;
            })}
            {r.at !== undefined && conv.usage?.[String(r.at)] && <UsageLine u={conv.usage[String(r.at)]} />}
          </div>
        ),
      )}
    </>
  );
}

function ThinkingLine({ text, live }: { text: string; live?: boolean }) {
  return (
    <details className="group text-body-sm text-muted" open={live}>
      <summary className="flex cursor-pointer list-none items-center gap-1.5 select-none">
        <Brain size={13} /> {live ? "Sta ragionando…" : "Ragionamento"}
      </summary>
      <p className="mt-1 border-l-2 border-line pl-3 whitespace-pre-wrap">{text}</p>
    </details>
  );
}
