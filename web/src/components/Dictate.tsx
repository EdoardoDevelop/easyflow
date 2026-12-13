// Dettatura: il microfono accanto al campo di scrittura. Usa il riconoscimento vocale del browser (Chrome su Android e
// sul PC, Safari su iPhone); il testo compare nel campo mentre si parla e si invia come uno scritto. Dove il browser non
// lo permette (per esempio alcune app installate sulla schermata Home di iPhone) avvisa e indica il microfono della
// tastiera, che funziona sempre.

import { useEffect, useRef, useState } from "react";
import { Mic, MicOff } from "lucide-react";
import { toast } from "./toast";
import { Button, cx } from "./ui";

// L'interfaccia non è in tutti i tipi di TypeScript: quanto serve qui.
interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
}
type RecognitionCtor = new () => Recognition;

function ctor(): RecognitionCtor | undefined {
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

export const canDictate = () => typeof window !== "undefined" && !!ctor();

const KEYBOARD = "Usa il microfono della tastiera del telefono per dettare.";

function errorText(code: string): string | null {
  switch (code) {
    case "aborted":
    case "no-speech":
      return null;
    case "not-allowed":
      return "Il microfono non è permesso: consentilo nelle impostazioni del browser per questo sito. " + KEYBOARD;
    case "service-not-allowed":
    case "network":
      return "Qui la dettatura non è disponibile. " + KEYBOARD;
    case "audio-capture":
      return "Nessun microfono trovato.";
    default:
      return `Dettatura non riuscita (${code}). ` + KEYBOARD;
  }
}

/** Il pulsante: tocca per parlare, tocca di nuovo per fermare. `onText` riceve il testo intero del campo. */
export function DictateButton({
  value,
  onText,
  disabled,
  variant,
}: {
  value: string;
  onText: (text: string) => void;
  disabled?: boolean;
  variant?: "secondary" | "ghost";
}) {
  const [on, setOn] = useState(false);
  const rec = useRef<Recognition | null>(null);
  const base = useRef("");
  const latest = useRef(onText);
  latest.current = onText;

  useEffect(() => () => rec.current?.abort(), []);

  if (!canDictate()) return null;

  const start = () => {
    const C = ctor()!;
    const r = new C();
    r.lang = "it-IT";
    // Su Android la modalità continua ripete le frasi già dette: lì si ferma alla pausa e si ritocca per continuare.
    r.continuous = !/Android/i.test(navigator.userAgent);
    r.interimResults = true;
    base.current = value.trim() ? value.trimEnd() + " " : "";
    r.onresult = (e) => {
      let said = "";
      for (let i = 0; i < e.results.length; i++) said += e.results[i][0].transcript;
      latest.current(base.current + said.trimStart());
    };
    r.onerror = (e) => {
      const msg = errorText(e.error);
      if (msg) toast(msg, { tone: "error" });
    };
    r.onend = () => {
      setOn(false);
      rec.current = null;
    };
    try {
      r.start();
      rec.current = r;
      setOn(true);
    } catch {
      toast("Qui la dettatura non è disponibile. " + KEYBOARD, { tone: "error" });
    }
  };

  return (
    <Button
      type="button"
      onClick={() => (on ? rec.current?.stop() : start())}
      disabled={disabled}
      aria-pressed={on}
      aria-label={on ? "Ferma la dettatura" : "Detta"}
      title={on ? "Ferma la dettatura" : "Detta"}
      variant={variant}
      className={cx("h-9 w-9 !px-0", on && "border-danger/40 bg-danger-bg text-danger animate-pulse")}
    >
      {on ? <MicOff size={16} /> : <Mic size={16} />}
    </Button>
  );
}
