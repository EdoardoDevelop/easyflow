// Test della copia locale: deve validare e comportarsi come il server (stessi casi di server/tests/api.rs).

import { describe, expect, it } from "vitest";
import cases from "../../../../server/tests/fixtures/validation.json";
import { ApiError, type User } from "../api";
import { apply, emptyReplica, isValidDate, parseTime, query, type ApplyCtx, type Replica } from "./replica";

const me: User = { id: 1, name: "Admin Prova", email: "admin@prova.test", role: "admin", title: "", capacity_hours: 40, active: true };

function replica(): Replica {
  const r = emptyReplica();
  r.me = me;
  r.users = [me];
  return r;
}

let next = 1;
const ctx = (): ApplyCtx => ({ me, newId: () => next++, now: "2026-12-03T08:00:00Z" });

/** Codice HTTP con cui la copia locale rifiuta una modifica (0 = accettata). */
function statusOf(fn: () => unknown): number {
  try {
    fn();
    return 0;
  } catch (e) {
    if (e instanceof ApiError) return e.status;
    throw e;
  }
}

describe("validazione di date e ore (stessi casi del server)", () => {
  it.each(cases.dates.valid)("data valida %s", (d) => {
    expect(isValidDate(d)).toBe(true);
    expect(statusOf(() => apply(replica(), "POST", "/work-items", { title: "data", start_date: d }, ctx()))).toBe(0);
  });

  it.each(cases.dates.invalid)("data non valida %j", (d) => {
    expect(isValidDate(d)).toBe(false);
    expect(statusOf(() => apply(replica(), "POST", "/work-items", { title: "data", due_date: d }, ctx()))).toBe(400);
  });

  it.each(cases.times.valid)("ora valida %s → %s", (input, norm) => {
    expect(parseTime(input)).toBe(norm);
    const w = apply(replica(), "POST", "/work-items", { title: "ora", due_date: "2026-12-03", due_time: input }, ctx()) as { due_time: string };
    expect(w.due_time).toBe(norm);
  });

  it.each(cases.times.invalid)("ora non valida %j", (t) => {
    expect(parseTime(t)).toBeNull();
    expect(statusOf(() => apply(replica(), "POST", "/work-items", { title: "ora", due_date: "2026-12-03", due_time: t }, ctx()))).toBe(400);
  });

  it.each(cases.ranges.valid)("intervallo valido %s → %s", (a, b) => {
    expect(statusOf(() => apply(replica(), "POST", "/work-items", { title: "x", start_date: a, due_date: b }, ctx()))).toBe(0);
  });

  it.each(cases.ranges.invalid)("intervallo non valido %s → %s", (a, b) => {
    expect(statusOf(() => apply(replica(), "POST", "/work-items", { title: "x", start_date: a, due_date: b }, ctx()))).toBe(400);
    expect(statusOf(() => apply(replica(), "POST", "/projects", { name: "x", start_date: a, end_date: b }, ctx()))).toBe(400);
  });
});

describe("host e riferimento esterno (come il server)", () => {
  it("toglie gli spazi, vuoto diventa null, oltre 200 caratteri è rifiutato", () => {
    const r = replica();
    const w = apply(r, "POST", "/work-items", { title: "x", host: "  srv-fs01, 10.0.1.12 ", external_ref: "   " }, ctx()) as { id: number; host: string | null; external_ref: string | null };
    expect([w.host, w.external_ref]).toEqual(["srv-fs01, 10.0.1.12", null]);
    expect(statusOf(() => apply(r, "PATCH", `/work-items/${w.id}`, { external_ref: "x".repeat(201) }, ctx()))).toBe(400);
    expect(statusOf(() => apply(r, "PATCH", `/work-items/${w.id}`, { external_ref: "è".repeat(200) }, ctx()))).toBe(0);
  });
});

describe("dipendenze del Gantt (stesso scenario del server)", () => {
  function plan() {
    const r = replica();
    const post = (path: string, body: object) => (apply(r, "POST", path, body, ctx()) as { id: number }).id;
    const patch = (id: number, body: object) => apply(r, "PATCH", `/tasks/${id}`, body, ctx());
    const w = post("/work-items", { title: "Migrazione server", status: "planned" });
    const a = post(`/work-items/${w}/tasks`, { title: "A", start_date: "2026-12-07", duration_days: 3 });
    const b = post(`/work-items/${w}/tasks`, { title: "B", start_date: "2026-12-10", duration_days: 2, predecessor_id: a });
    const c = post(`/work-items/${w}/tasks`, { title: "C", start_date: "2026-12-14", duration_days: 1, predecessor_id: b });
    return { r, post, patch, a, b, c, start: (id: number) => r.tasks[id].start_date };
  }

  it("rifiuta cicli, auto-dipendenze e predecessori di altri lavori", () => {
    const { post, patch, a, c } = plan();
    expect(statusOf(() => patch(a, { predecessor_id: c }))).toBe(400);
    expect(statusOf(() => patch(a, { predecessor_id: a }))).toBe(400);
    const other = post("/work-items", { title: "Altro lavoro", status: "planned" });
    expect(statusOf(() => post(`/work-items/${other}/tasks`, { title: "Z", predecessor_id: a }))).toBe(400);
    expect(statusOf(() => post(`/work-items/${other}/tasks`, { title: "Z", predecessor_id: 999_999 }))).toBe(400);
  });

  it("accetta predecessori di altri lavori dello stesso progetto", () => {
    const { post } = plan();
    const p = post("/projects", { name: "Progetto" });
    const x = post("/work-items", { title: "X", status: "planned", project_id: p });
    const y = post("/work-items", { title: "Y", status: "planned", project_id: p });
    const tx = post(`/work-items/${x}/tasks`, { title: "TX", start_date: "2026-12-07", duration_days: 1 });
    expect(statusOf(() => post(`/work-items/${y}/tasks`, { title: "TY", predecessor_id: tx }))).toBe(0);
  });

  it("sposta le attività successive quando cambia la fine del predecessore", () => {
    const { patch, a, b, c, start } = plan();
    patch(a, { duration_days: 5 });
    expect([start(b), start(c)]).toEqual(["2026-12-12", "2026-12-16"]);
    patch(a, { start_date: "2026-12-01" });
    expect([start(b), start(c)]).toEqual(["2026-12-06", "2026-12-10"]);
    // Le completate non si spostano (e non spostano le loro successive).
    patch(b, { done: true });
    patch(a, { start_date: "2026-12-03" });
    expect([start(b), start(c)]).toEqual(["2026-12-06", "2026-12-10"]);
    // Mai prima della fine del predecessore.
    patch(b, { done: false });
    patch(c, { start_date: "2026-12-08" });
    patch(b, { duration_days: 4 });
    expect(start(c)).toBe("2026-12-10");
  });
});

describe("la mia giornata nella copia locale", () => {
  it("aggiunge, rifiuta date non valide, toglie e segue la cancellazione del lavoro", () => {
    const r = replica();
    const w = apply(r, "POST", "/work-items", { title: "oggi" }, ctx()) as { id: number };
    expect(apply(r, "PUT", `/my-day/${w.id}`, { day: "2026-12-05" }, ctx())).toEqual({ work_item_id: w.id, day: "2026-12-05" });
    expect(query(r, "/my-day")).toEqual([{ work_item_id: w.id, day: "2026-12-05" }]);
    expect(statusOf(() => apply(r, "PUT", `/my-day/${w.id}`, { day: "domani" }, ctx()))).toBe(400);
    expect(statusOf(() => apply(r, "PUT", "/my-day/9999", { day: "2026-12-05" }, ctx()))).toBe(404);
    apply(r, "DELETE", `/my-day/${w.id}`, null, ctx());
    expect(query(r, "/my-day")).toEqual([]);
    apply(r, "PUT", `/my-day/${w.id}`, { day: "2026-12-05" }, ctx());
    apply(r, "DELETE", `/work-items/${w.id}`, null, ctx());
    expect(query(r, "/my-day")).toEqual([]);
  });
});

describe("viste salvate", () => {
  it("come il server: spazi tolti, ordine mantenuto, nomi vuoti e doppioni rifiutati", () => {
    const r = replica();
    apply(r, "PUT", "/views", [{ name: " Rete ", qs: "categoria=rete" }, { name: "Miei", qs: "responsabile=1" }], ctx());
    expect(query(r, "/views")).toEqual([
      { name: "Rete", qs: "categoria=rete" },
      { name: "Miei", qs: "responsabile=1" },
    ]);
    expect(statusOf(() => apply(r, "PUT", "/views", [{ name: "  ", qs: "" }], ctx()))).toBe(400);
    expect(statusOf(() => apply(r, "PUT", "/views", [{ name: "Miei", qs: "" }, { name: "miei", qs: "" }], ctx()))).toBe(400);
    expect(query(r, "/views")).toHaveLength(2);
  });
});
