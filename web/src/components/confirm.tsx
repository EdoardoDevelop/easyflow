// Richiesta di conferma con lo stile dell'app (al posto di `confirm()` del browser):
// `if (await ask({ ... })) ...`. Invio conferma, Esc annulla.

import { useState, useSyncExternalStore } from "react";
import { Button, Modal } from "./ui";

interface Ask {
  title: string;
  message?: string;
  confirmLabel?: string;
  danger?: boolean;
  /** Con un campo di testo: il valore scritto viene passato a `onText`. */
  input?: { placeholder?: string; onText: (v: string) => void };
  resolve: (ok: boolean) => void;
}

let current: Ask | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function ask(opts: Omit<Ask, "resolve">): Promise<boolean> {
  current?.resolve(false);
  return new Promise((resolve) => {
    current = { ...opts, resolve };
    emit();
  });
}

/** Chiede un testo breve (es. il nome di una vista). `null` se annullato o vuoto. */
export function askText(opts: { title: string; message?: string; placeholder?: string; confirmLabel?: string }): Promise<string | null> {
  let text = "";
  return ask({ ...opts, input: { placeholder: opts.placeholder, onText: (v) => (text = v) } }).then((ok) =>
    ok && text.trim() ? text.trim() : null,
  );
}

function close(ok: boolean) {
  const c = current;
  current = null;
  emit();
  c?.resolve(ok);
}

export function ConfirmHost() {
  const a = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
  if (!a) return null;
  return <AskModal key={a.title} a={a} />;
}

function AskModal({ a }: { a: Ask }) {
  const [text, setText] = useState("");
  return (
    <Modal
      title={a.title}
      onClose={() => close(false)}
      width="max-w-md"
      footer={
        <>
          <Button onClick={() => close(false)}>Annulla</Button>
          <Button autoFocus={!a.input} variant={a.danger ? "destructive" : "primary"} onClick={() => close(true)}>
            {a.confirmLabel ?? "Conferma"}
          </Button>
        </>
      }
    >
      {a.message && <p className="whitespace-pre-line text-body-md text-subtle-fg">{a.message}</p>}
      {a.input && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            close(true);
          }}
        >
          <input
            autoFocus
            className="input mt-2"
            placeholder={a.input.placeholder}
            value={text}
            maxLength={60}
            onChange={(e) => {
              setText(e.target.value);
              a.input!.onText(e.target.value);
            }}
          />
        </form>
      )}
    </Modal>
  );
}
