// Casella dei commenti con i suggerimenti «@»: scrivendo «@lu» compaiono le persone che corrispondono; Invio, Tab o
// un clic inseriscono il nome intero. Le persone menzionate ricevono un avviso.

import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useLookups } from "../lib/hooks";
import { findMentions, mentionAt, suggest } from "../lib/mentions";
import { Avatar, cx } from "./ui";

export function MentionInput({
  value,
  onChange,
  onKeyDown,
  placeholder,
  className,
  rows = 2,
}: {
  value: string;
  onChange: (v: string) => void;
  onKeyDown?: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
  placeholder?: string;
  className?: string;
  rows?: number;
}) {
  const L = useLookups();
  const ref = useRef<HTMLTextAreaElement>(null);
  const [at, setAt] = useState<{ start: number; query: string } | null>(null);
  const [sel, setSel] = useState(0);
  const list = at ? suggest(L.activeUsers, at.query) : [];
  const open = list.length > 0;

  const refresh = (el: HTMLTextAreaElement) => {
    setAt(mentionAt(el.value, el.selectionStart ?? el.value.length));
    setSel(0);
  };
  const pick = (name: string) => {
    const el = ref.current;
    if (!el || !at) return;
    const caret = el.selectionStart ?? value.length;
    const next = `${value.slice(0, at.start)}@${name} ${value.slice(caret)}`;
    const pos = at.start + name.length + 2;
    onChange(next);
    setAt(null);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(pos, pos);
    });
  };

  return (
    <div className="relative flex-1">
      <textarea
        ref={ref}
        className={className}
        rows={rows}
        placeholder={placeholder}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          refresh(e.target);
        }}
        onClick={(e) => refresh(e.currentTarget)}
        onBlur={() => setTimeout(() => setAt(null), 150)}
        onKeyDown={(e) => {
          if (open && !e.ctrlKey && !e.metaKey) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setSel((s) => (s + (e.key === "ArrowDown" ? 1 : list.length - 1)) % list.length);
              return;
            }
            if (e.key === "Enter" || e.key === "Tab") {
              e.preventDefault();
              pick(list[sel].name);
              return;
            }
            if (e.key === "Escape") {
              e.preventDefault();
              setAt(null);
              return;
            }
          }
          onKeyDown?.(e);
        }}
        aria-autocomplete="list"
        aria-expanded={open}
      />
      {open && (
        <ul
          role="listbox"
          className="absolute bottom-full left-0 z-20 mb-1 w-64 overflow-hidden rounded-md border border-line bg-surface py-1 shadow-lg"
        >
          {list.map((u, i) => (
            <li key={u.id} role="option" aria-selected={i === sel}>
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(u.name);
                }}
                className={cx(
                  "flex w-full items-center gap-2 px-3 py-1.5 text-left text-body-md",
                  i === sel ? "bg-primary-container" : "hover:bg-subtle",
                )}
              >
                <Avatar user={L.user(u.id)} size={22} /> {u.name}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Evidenzia le menzioni nel testo di un commento (da passare a `Markdown`). */
export function useMentionHighlight() {
  const L = useLookups();
  return (text: string, key: string): ReactNode[] => {
    const ms = findMentions(text, L.users);
    if (!ms.length) return [text];
    const out: ReactNode[] = [];
    let last = 0;
    ms.forEach((m, i) => {
      if (m.start > last) out.push(text.slice(last, m.start));
      out.push(
        <span key={`${key}-${i}`} className="rounded bg-primary-container px-0.5 font-medium text-on-primary-container">
          {text.slice(m.start, m.end)}
        </span>,
      );
      last = m.end;
    });
    if (last < text.length) out.push(text.slice(last));
    return out;
  };
}
