// Menzioni nei commenti: «@Luca Ferri» oppure, se nessun altro ha lo stesso nome, «@Luca». Il testo resta quello
// scritto; il server applica la stessa regola (`server/src/mentions.rs`) e avvisa chi è menzionato.

export interface Named {
  id: number;
  name: string;
}

const norm = (s: string) => s.trim().split(/\s+/).join(" ").toLowerCase();
const isWord = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);

/** Nomi con cui si può menzionare ciascuna persona (minuscoli), dal più lungo. */
function tokens(users: Named[]): [string, number][] {
  const first = new Map<string, number>();
  for (const u of users) {
    const f = u.name.trim().split(/\s+/)[0]?.toLowerCase();
    if (f) first.set(f, (first.get(f) ?? 0) + 1);
  }
  const out: [string, number][] = [];
  for (const u of users) {
    const full = norm(u.name);
    if (!full) continue;
    const f = u.name.trim().split(/\s+/)[0].toLowerCase();
    if (f !== full && first.get(f) === 1) out.push([f, u.id]);
    out.push([full, u.id]);
  }
  return out.sort((a, b) => [...b[0]].length - [...a[0]].length);
}

export interface Mention {
  start: number;
  end: number;
  id: number;
}

/** Menzioni nel testo, con la posizione (per evidenziarle). */
export function findMentions(text: string, users: Named[]): Mention[] {
  const toks = tokens(users);
  const out: Mention[] = [];
  for (let i = text.indexOf("@"); i >= 0; i = text.indexOf("@", i + 1)) {
    if (isWord([...text.slice(Math.max(0, i - 2), i)].pop())) continue; // un indirizzo email
    for (const [tok, id] of toks) {
      const end = i + 1 + tok.length;
      if (text.slice(i + 1, end).toLowerCase() === tok && !isWord([...text.slice(end, end + 2)][0])) {
        out.push({ start: i, end, id });
        break;
      }
    }
  }
  return out;
}

/** Persone menzionate, senza doppioni. */
export function mentioned(text: string, users: Named[]): number[] {
  return [...new Set(findMentions(text, users).map((m) => m.id))];
}

/** Parola dopo «@» che si sta scrivendo al cursore (per i suggerimenti), o null. */
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const m = before.match(/(^|[^\p{L}\p{N}])@([\p{L}\p{N}'.-]*(?: [\p{L}\p{N}'.-]*)?)$/u);
  if (!m) return null;
  return { start: caret - m[2].length - 1, query: m[2] };
}

/** Persone che corrispondono a quanto scritto dopo «@» (nome o cognome che inizia così). */
export function suggest(users: Named[], query: string, limit = 6): Named[] {
  const q = norm(query);
  if (!q) return users.slice(0, limit);
  return users
    .filter((u) => {
      const n = norm(u.name);
      return n.startsWith(q) || n.split(" ").some((w) => w.startsWith(q));
    })
    .slice(0, limit);
}
