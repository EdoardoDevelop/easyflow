// Lavori ricorrenti: stessi casi del server (server/tests/fixtures/recurrence.json).

import { describe, expect, it } from "vitest";
import cases from "../../../server/tests/fixtures/recurrence.json";
import { ApiError, type User } from "./api";
import { apply, emptyReplica, type ApplyCtx } from "./local/replica";
import { describeRecurrence, nextOccurrence, normalizeRecurrence, type Recurrence } from "./recurrence";

const full = (r: object) => normalizeRecurrence(r, "2026-01-01") as Recurrence;

describe("ricorrenza (stessi casi del server)", () => {
  it.each(cases.next)("prossima data %#", (c) => {
    // Le regole dei casi sono già complete: le si usa così come sono, con i valori predefiniti.
    const r = { interval: 1, weekdays: [], day: null, until: null, ...(c.rule as object) } as unknown as Recurrence;
    expect(nextOccurrence(c.anchor, r, c.today)).toBe(c.next);
  });
  it.each(cases.normalize.valid)("regola valida %#", (c) => {
    expect(normalizeRecurrence(c.rule, c.anchor)).toEqual(c.out);
  });
  it.each(cases.normalize.invalid)("regola non valida %#", (c) => {
    expect(() => normalizeRecurrence(c.rule, c.anchor)).toThrow(ApiError);
  });
  it.each(cases.describe)("descrizione %#", (c) => {
    expect(describeRecurrence({ ...full({ freq: "daily" }), ...c.rule } as Recurrence, c.month)).toBe(c.text);
  });
});

const me: User = { id: 1, name: "Admin Prova", email: "admin@prova.test", role: "admin", title: "", capacity_hours: 40, active: true };
let next = 1;
const ctx = (): ApplyCtx => ({ me, newId: () => next++, now: "2026-12-03T08:00:00Z" });

describe("ricorrenza nella copia locale", () => {
  it("valida come il server e non crea occorrenze da sola", () => {
    const r = emptyReplica();
    r.me = me;
    r.users = [me];
    expect(() => apply(r, "POST", "/work-items", { title: "x", recurrence: { freq: "daily" } }, ctx())).toThrow(/serve una data/);
    const w = apply(
      r,
      "POST",
      "/work-items",
      { title: "Backup", due_date: "2026-12-07", recurrence: { freq: "weekly" }, recurrence_prev_id: 99 },
      ctx(),
    ) as {
      id: number;
      recurrence: Recurrence;
      recurrence_prev_id: number | null;
    };
    expect(w.recurrence).toEqual({ freq: "weekly", interval: 1, weekdays: [1], day: null, until: null });
    expect(w.recurrence_prev_id).toBeNull();
    const before = Object.keys(r.work_items).length;
    const done = apply(r, "PATCH", `/work-items/${w.id}`, { status: "done", recurrence_prev_id: 5 }, ctx()) as {
      recurrence_prev_id: number | null;
    };
    expect(done.recurrence_prev_id).toBeNull();
    expect(Object.keys(r.work_items).length).toBe(before);
    expect(() => apply(r, "PATCH", `/work-items/${w.id}`, { due_date: null }, ctx())).toThrow(/serve una data/);
  });
});
