import { describe, expect, it } from "vitest";
import { period } from "./dates";
import { deadlineText, groupProgress, itemProgress } from "./progress";

const item = (status: string, tasks_total: number, tasks_done: number) => ({ status, tasks_total, tasks_done }) as never;

describe("avanzamento sulle attività", () => {
  it("un lavoro conta le attività completate", () => {
    expect(itemProgress(item("in_progress", 5, 3))).toEqual({ pct: 60, done: 3, total: 5 });
    expect(itemProgress(item("done", 4, 1)).pct).toBe(100);
    expect(itemProgress(item("planned", 0, 0)).pct).toBe(0);
    expect(itemProgress(item("done", 0, 0)).pct).toBe(100);
  });
  it("un progetto somma le attività dei suoi lavori, senza gli annullati", () => {
    const p = groupProgress([item("in_progress", 4, 2), item("done", 0, 0), item("cancelled", 10, 0)]);
    expect(p).toEqual({ pct: 60, done: 3, total: 5 });
    expect(groupProgress([]).pct).toBe(0);
  });
  it("scadenza", () => {
    expect(deadlineText("2026-12-01", "2026-12-03")).toMatchObject({ text: "scaduto da 2 giorni", late: true });
    expect(deadlineText("2026-12-03", "2026-12-03")).toMatchObject({ text: "scade oggi", soon: true });
    expect(deadlineText("2026-12-20", "2026-12-03")).toMatchObject({ text: "tra 17 giorni", soon: false });
  });
});

describe("periodo della Timeline", () => {
  it("settimana, mese, semestre e anno", () => {
    expect(period("week", 0, "2026-12-03")).toEqual({ from: "2026-11-30", days: 7 });
    expect(period("month", 0, "2026-12-03")).toEqual({ from: "2026-12-01", days: 31 });
    expect(period("month", 2, "2026-12-03")).toEqual({ from: "2027-02-01", days: 28 });
    expect(period("semester", 0, "2026-12-03")).toEqual({ from: "2026-07-01", days: 184 });
    expect(period("semester", 1, "2026-12-03")).toEqual({ from: "2027-01-01", days: 181 });
    expect(period("year", -1, "2026-12-03")).toEqual({ from: "2025-01-01", days: 365 });
  });
});
