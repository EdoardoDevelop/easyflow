// «Talenti: cambio telefono interno 200» → lavoro con cliente Talenti e titolo «Cambio telefono interno 200».
// Il nome prima dei due punti deve corrispondere a un cliente esistente (maiuscole, accenti e forme come «Srl»
// non contano) oppure essere l'inizio, unico, del nome di un cliente. Altrimenti il testo resta così com'è.

import type { Customer } from "./api";

export type PrefixMatch =
  { kind: "customer"; customer: Customer; title: string } | { kind: "unknown"; name: string; title: string } | { kind: "none" };

const LEGAL = /\b(s\.?r\.?l\.?s?|s\.?p\.?a\.?|s\.?a\.?s\.?|s\.?n\.?c\.?|spa|srl|snc|sas|ltd|gmbh|& c\.?)\b/g;

/** Nome confrontabile: minuscole, senza accenti, senza forma societaria e punteggiatura. */
export function normName(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(LEGAL, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function parseCustomerPrefix(text: string, customers: Customer[]): PrefixMatch {
  const m = text.match(/^\s*([^:\n]{2,60}?)\s*:\s+(\S.*)$/s);
  if (!m) return { kind: "none" };
  const [, rawName, rest] = m;
  // Un indirizzo («https://…») o un'ora («ore 9: …») non sono un cliente.
  if (/^(https?|ftp|mailto)$/i.test(rawName) || /\d$/.test(rawName.trim())) return { kind: "none" };
  const title = rest.trim().replace(/^\p{Ll}/u, (c) => c.toUpperCase());
  const key = normName(rawName);
  if (!key) return { kind: "none" };
  // Prima i clienti attivi, poi gli archiviati (meglio ritrovare un cliente archiviato che crearne un doppione).
  let exact: Customer[] = [];
  let starts: Customer[] = [];
  for (const pool of [customers.filter((c) => !c.archived), customers.filter((c) => c.archived)]) {
    exact = pool.filter((c) => normName(c.name) === key);
    if (exact.length === 1) return { kind: "customer", customer: exact[0], title };
    starts = pool.filter((c) => normName(c.name).startsWith(`${key} `));
    if (starts.length === 1 && !exact.length) return { kind: "customer", customer: starts[0], title };
    if (exact.length || starts.length) return { kind: "none" }; // ambiguo
  }
  // «Rossi: …» per «Studio Rossi & Partners»: una parola del nome inizia così, ed è l'unico cliente attivo.
  const words = customers.filter(
    (c) =>
      !c.archived &&
      normName(c.name)
        .split(" ")
        .some((_, i, all) => all.slice(i).join(" ").startsWith(key)),
  );
  if (words.length === 1) return { kind: "customer", customer: words[0], title };
  // Troppo lungo o con più parole: probabilmente non è il nome di un cliente («Nota per domani: …»).
  if (exact.length + starts.length === 0 && rawName.trim().split(/\s+/).length <= 3)
    return { kind: "unknown", name: rawName.trim(), title };
  return { kind: "none" };
}

/**
 * Clienti da suggerire mentre si scrive il nome prima dei due punti: quelli il cui nome (o una sua parola) inizia
 * con il testo scritto, prima chi inizia proprio così. Niente suggerimenti dopo i due punti o con meno di 2 lettere.
 */
export function suggestCustomers(text: string, customers: Customer[], limit = 6): Customer[] {
  if (text.includes(":")) return [];
  const key = normName(text);
  if (key.length < 2) return [];
  const starts: Customer[] = [];
  const words: Customer[] = [];
  for (const c of customers) {
    const n = normName(c.name);
    if (n === key && c.name.trim().toLowerCase() === text.trim().toLowerCase()) continue;
    if (n.startsWith(key)) starts.push(c);
    else if (n.split(" ").some((w) => w.startsWith(key)) || (key.includes(" ") && n.includes(key))) words.push(c);
  }
  const byName = (a: Customer, b: Customer) => a.name.localeCompare(b.name);
  return [...starts.sort(byName), ...words.sort(byName)].slice(0, limit);
}
