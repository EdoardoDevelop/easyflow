// Markdown leggero per descrizioni e commenti: blocchi di codice (con «Copia»), `codice`, **grassetto**,
// elenchi, titoli, citazioni e link. Produce elementi React (mai HTML grezzo), quindi è sicuro con qualsiasi testo.

import { useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";

type Block =
  | { kind: "code"; lang: string; text: string }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "heading"; text: string }
  | { kind: "quote"; text: string }
  | { kind: "para"; text: string };

export function parseBlocks(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const out: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push({ kind: "para", text: para.join("\n") });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = line.match(/^\s*```\s*([\w+-]*)\s*$/);
    if (fence) {
      flush();
      const code: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) code.push(lines[i++]);
      out.push({ kind: "code", lang: fence[1], text: code.join("\n") });
      continue;
    }
    const bullet = line.match(/^\s*[-*•]\s+(.*)$/);
    const num = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (bullet || num) {
      flush();
      const ordered = !!num;
      const items = [(bullet ?? num)![1]];
      while (i + 1 < lines.length) {
        const next = ordered ? lines[i + 1].match(/^\s*\d+[.)]\s+(.*)$/) : lines[i + 1].match(/^\s*[-*•]\s+(.*)$/);
        if (!next) break;
        items.push(next[1]);
        i++;
      }
      out.push({ kind: "list", ordered, items });
      continue;
    }
    const heading = line.match(/^#{1,4}\s+(.*)$/);
    if (heading) {
      flush();
      out.push({ kind: "heading", text: heading[1] });
      continue;
    }
    const quote = line.match(/^>\s?(.*)$/);
    if (quote) {
      flush();
      out.push({ kind: "quote", text: quote[1] });
      continue;
    }
    if (!line.trim()) flush();
    else para.push(line);
  }
  flush();
  return out;
}

const SAFE_URL = /^(https?:\/\/|mailto:)/i;

/** Testo in linea: `codice`, **grassetto**, [testo](indirizzo) e indirizzi nudi diventano link. */
/** Evidenzia parti del testo semplice (es. le menzioni): riceve il testo, restituisce i pezzi. */
/** Testo con grassetto, codice e link. */
export const inline = (text: string, keyBase = "i") => inlineMd(text, keyBase);

export type Highlight = (text: string, key: string) => ReactNode[];

export function inlineMd(text: string, keyBase = "i", hl?: Highlight): ReactNode[] {
  const raw: ReactNode[] = [];
  const out = { push: (...n: ReactNode[]) => raw.push(...n) };
  const re = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\[[^\]\n]+\]\([^)\s]+\))|((?:https?:\/\/)[^\s<>()]+[^\s<>().,;:!?'"])/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let n = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const k = `${keyBase}-${n++}`;
    if (m[1]) {
      out.push(
        <code key={k} className="rounded bg-subtle px-1 py-0.5 font-mono text-[0.9em] text-fg">
          {m[1].slice(1, -1)}
        </code>,
      );
    } else if (m[2]) {
      out.push(<strong key={k}>{m[2].slice(2, -2)}</strong>);
    } else if (m[3]) {
      const [, label, href] = m[3].match(/^\[([^\]]+)\]\(([^)]+)\)$/)!;
      out.push(
        SAFE_URL.test(href) ? (
          <ExtLink key={k} href={href}>
            {label}
          </ExtLink>
        ) : (
          m[3]
        ),
      );
    } else if (m[4]) {
      out.push(
        <ExtLink key={k} href={m[4]}>
          {m[4]}
        </ExtLink>,
      );
    }
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return hl ? raw.flatMap((n, i) => (typeof n === "string" ? hl(n, `${keyBase}-h${i}`) : [n])) : raw;
}

function ExtLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="break-all text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary"
    >
      {children}
    </a>
  );
}

export function Markdown({ text, className, highlight }: { text: string; className?: string; highlight?: Highlight }) {
  const inline = (t: string, k?: string) => inlineMd(t, k, highlight);
  const blocks = parseBlocks(text);
  return (
    <div className={`space-y-2 text-body-md leading-relaxed break-words text-subtle-fg ${className ?? ""}`}>
      {blocks.map((b, i) => {
        switch (b.kind) {
          case "code":
            return <CodeBlock key={i} text={b.text} lang={b.lang} />;
          case "list": {
            const Tag = b.ordered ? "ol" : "ul";
            return (
              <Tag key={i} className={`space-y-0.5 pl-5 ${b.ordered ? "list-decimal" : "list-disc"}`}>
                {b.items.map((it, j) => (
                  <li key={j}>{inline(it, `${i}-${j}`)}</li>
                ))}
              </Tag>
            );
          }
          case "heading":
            return (
              <p key={i} className="pt-1 font-semibold text-fg">
                {inline(b.text, String(i))}
              </p>
            );
          case "quote":
            return (
              <blockquote key={i} className="border-l-2 border-line-strong pl-3 text-muted">
                {inline(b.text, String(i))}
              </blockquote>
            );
          default:
            return (
              <p key={i} className="whitespace-pre-wrap">
                {inline(b.text, String(i))}
              </p>
            );
        }
      })}
    </div>
  );
}

function CodeBlock({ text, lang }: { text: string; lang: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="group relative">
      <pre className="overflow-x-auto rounded-md border border-line bg-bg px-3 py-2 font-mono text-body-sm leading-relaxed text-fg">
        {lang && <span className="mb-1 block text-label-sm text-muted select-none">{lang}</span>}
        <code>{text}</code>
      </pre>
      <button
        type="button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          } catch {
            /* senza appunti: si seleziona a mano */
          }
        }}
        className="absolute top-1.5 right-1.5 flex items-center gap-1 rounded border border-line bg-surface px-1.5 py-0.5 text-label-sm text-muted opacity-100 hover:text-fg sm:opacity-0 sm:group-hover:opacity-100 sm:focus:opacity-100"
        aria-label="Copia il codice"
      >
        {copied ? <Check size={12} /> : <Copy size={12} />} {copied ? "Copiato" : "Copia"}
      </button>
    </div>
  );
}

export function MarkdownHint() {
  return (
    <span title="```blocco di codice```, `codice`, **grassetto**, - elenco, [testo](https://…)">
      Markdown: <code className="font-mono">```codice```</code>, <code className="font-mono">`ip`</code>, link
    </span>
  );
}
