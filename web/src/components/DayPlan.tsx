// «Giornata consigliata»: una volta al giorno l'assistente legge lavori, giornata, ticket, calendario, email e To Do
// e propone cosa fare e in che ordine. Solo lettura (non modifica nulla); si rigenera a richiesta e si può
// continuare nella chat. Si apre in una finestra dal pulsante nella chat e in «La mia giornata»; il piano è uno al
// giorno per persona (sul server, con la copia sul dispositivo per rileggerlo offline).

import { useEffect, useRef, useState } from "react";
import { RefreshCw, MessageSquare, Sparkles } from "lucide-react";
import { useMe, useSettings } from "../lib/hooks";
import { todayISO } from "../lib/dates";
import { aiReady, useAi } from "../lib/ai/prefs";
import { useAiConfigured } from "../lib/ai/configured";
import {
  PLAN_PROMPT,
  errorText,
  lastText,
  loadPlan,
  newConversation,
  runTurn,
  saveChat,
  savePlan,
  type Conversation,
  type DayPlan,
} from "../lib/ai/agent";
import { Markdown } from "./Markdown";
import { Button, Card, Modal } from "./ui";

/** Una sola generazione automatica per giorno e per dispositivo, anche se la pagina si riapre. */
const autoKey = (uid: number) => `ef_ai_plan_auto_${uid}`;

export function DayPlanCard({
  onContinue,
  compact,
  bare,
}: {
  onContinue?: (c: Conversation) => void;
  compact?: boolean;
  /** Senza la scheda intorno (dentro la finestra). */
  bare?: boolean;
}) {
  const me = useMe().data!;
  const ai = useAi(me.id);
  const team = useSettings().data?.team_name ?? "";
  const [plan, setPlan] = useState<DayPlan | null | undefined>(undefined);
  const [live, setLive] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);
  const today = todayISO();
  const state = ai.data;
  const ready = aiReady(state, me.id) && !!state?.prefs.plan;

  const generate = async () => {
    if (!state || busy) return;
    setBusy(true);
    setError(null);
    setLive("");
    try {
      const conv = await runTurn(
        newConversation(),
        PLAN_PROMPT,
        { me, state, team, readOnly: true },
        { onText: (d) => setLive((t) => t + d), onStep: () => setLive(""), confirm: async () => false },
      );
      const p: DayPlan = {
        day: todayISO(),
        text: lastText(conv),
        at: new Date().toISOString(),
        conv: { ...conv, title: `Giornata del ${todayISO()}` },
      };
      await savePlan(me.id, p);
      setPlan(p);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
      setLive("");
    }
  };

  useEffect(() => {
    void loadPlan(me.id).then(setPlan);
  }, [me.id]);

  useEffect(() => {
    if (!ready || plan === undefined || started.current) return;
    if (plan?.day === today) return;
    try {
      if (localStorage.getItem(autoKey(me.id)) === today) return;
      localStorage.setItem(autoKey(me.id), today);
    } catch {
      /* archiviazione non disponibile */
    }
    started.current = true;
    void generate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, plan, today]);

  if (!ready) return null;
  const current = plan?.day === today ? plan : null;
  const text = busy ? live : (current?.text ?? "");

  const actions = (
    <div className="flex shrink-0 items-center gap-1">
      {current && onContinue && !busy && (
        <Button
          size="sm"
          variant="ghost"
          aria-label="Continua nella chat"
          title="Continua nella chat"
          onClick={async () => {
            await saveChat(me.id, current.conv);
            onContinue(current.conv);
          }}
        >
          <MessageSquare size={14} /> <span className="hidden sm:inline">Continua nella chat</span>
        </Button>
      )}
      <Button
        size="sm"
        variant="ghost"
        onClick={() => void generate()}
        disabled={busy}
        aria-label={current ? "Rigenera" : "Prepara"}
        title={current ? "Rigenera" : "Prepara"}
      >
        <RefreshCw size={14} className={busy ? "animate-spin" : undefined} />{" "}
        <span className={current && !busy ? "hidden sm:inline" : undefined}>{busy ? "Preparo…" : current ? "Rigenera" : "Prepara"}</span>
      </Button>
    </div>
  );
  const content = (
    <>
      {text ? (
        <Markdown text={text} className="min-w-0 text-fg [overflow-wrap:anywhere]" />
      ) : busy ? (
        <p className="animate-pulse text-body-sm text-muted">Leggo lavori, ticket, calendario ed email…</p>
      ) : error ? (
        <p className="text-body-sm text-danger">{error}</p>
      ) : plan ? (
        <p className="text-body-sm text-muted">Il piano di oggi non è ancora pronto: premi «Prepara».</p>
      ) : (
        <p className="text-body-sm text-muted">Premi «Prepara» per avere il piano della giornata.</p>
      )}
      {error && text && <p className="mt-2 text-body-sm text-danger">{error}</p>}
    </>
  );
  if (bare)
    return (
      <div className="space-y-3">
        <div className="flex justify-end">{actions}</div>
        {content}
      </div>
    );
  return (
    <Card
      title="Giornata consigliata"
      icon={Sparkles}
      tone="violet"
      actions={actions}
      bodyClass={compact ? "max-h-96 overflow-y-auto p-4" : "p-4"}
    >
      {content}
    </Card>
  );
}

/** Pulsante «Giornata consigliata» che apre il piano in una finestra (solo con l'assistente pronto e il piano acceso). */
export function DayPlanButton({ onContinue, className }: { onContinue: (c: Conversation) => void; className?: string }) {
  const me = useMe().data!;
  const state = useAi(me.id).data;
  const configured = useAiConfigured(me.id);
  const [open, setOpen] = useState(false);
  if (!configured || !aiReady(state, me.id) || !state?.prefs.plan) return null;
  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        className={className}
        onClick={() => setOpen(true)}
        aria-label="Giornata consigliata"
        title="Giornata consigliata"
      >
        {/* Sul telefono solo il simbolo: il titolo della conversazione ha bisogno di spazio. */}
        <Sparkles size={15} /> <span className="hidden sm:inline">Giornata consigliata</span>
      </Button>
      {open && (
        <Modal title="Giornata consigliata" onClose={() => setOpen(false)} width="max-w-3xl">
          <div className="max-h-[70vh] overflow-y-auto">
            <DayPlanCard
              bare
              onContinue={(c) => {
                setOpen(false);
                onContinue(c);
              }}
            />
          </div>
        </Modal>
      )}
    </>
  );
}
