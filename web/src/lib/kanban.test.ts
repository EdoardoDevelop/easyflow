import { describe, expect, it } from "vitest";
import type { WorkItem } from "./api";
import { dueBucket, kanbanColumns, listSections, parseKanbanGroup, parseListGroup } from "./kanban";

const TODAY = "2026-12-05";
let next = 1;
const item = (o: Partial<WorkItem>): WorkItem =>
  ({
    id: next++,
    title: "x",
    status: "planned",
    priority: "normal",
    owner_id: null,
    due_date: null,
    completed_at: null,
    ...o,
  }) as WorkItem;
const users = [
  { id: 1, name: "Sara", active: true },
  { id: 2, name: "Anna", active: true },
  { id: 3, name: "Ex collega", active: false },
] as never;

describe("Kanban raggruppato", () => {
  it("raggruppamento sconosciuto = per stato", () => {
    expect(parseKanbanGroup(null)).toBe("stato");
    expect(parseKanbanGroup("boh")).toBe("stato");
    expect(parseKanbanGroup("priorita")).toBe("priorita");
  });

  it("per stato: completati solo degli ultimi 14 giorni, annullati esclusi", () => {
    const cols = kanbanColumns(
      [
        item({ status: "done", completed_at: "2026-12-01T10:00:00Z" }),
        item({ status: "done", completed_at: "2026-11-01T10:00:00Z" }),
        item({ status: "cancelled" }),
        item({ status: "in_progress" }),
      ],
      "stato",
      users,
      TODAY,
    );
    expect(cols.map((c) => c.key)).toEqual(["inbox", "planned", "in_progress", "waiting", "blocked", "done"]);
    expect(cols.find((c) => c.key === "done")!.items).toHaveLength(1);
    expect(cols.find((c) => c.key === "in_progress")!.patch).toEqual({
      status: "in_progress",
    });
  });

  it("per priorità: aperti nelle colonne, completati recenti a parte, urgenti in alto per scadenza", () => {
    const a = item({ priority: "high", due_date: "2026-12-10" });
    const b = item({ priority: "high", due_date: "2026-12-06" });
    const d = item({
      priority: "high",
      status: "done",
      completed_at: "2026-12-04T08:00:00Z",
    });
    const cols = kanbanColumns([a, b, d], "priorita", users, TODAY);
    const high = cols.find((c) => c.key === "high")!;
    expect(high.items.map((i) => i.id)).toEqual([b.id, a.id]);
    expect(high.done.map((i) => i.id)).toEqual([d.id]);
    expect(high.patch).toEqual({ priority: "high" });
  });

  it("per scadenza: gruppi e nessun rilascio", () => {
    expect(dueBucket(item({ due_date: "2026-12-01" }), TODAY)).toBe("late");
    expect(dueBucket(item({ due_date: TODAY }), TODAY)).toBe("today");
    expect(dueBucket(item({ due_date: "2026-12-12" }), TODAY)).toBe("week");
    expect(dueBucket(item({ due_date: "2026-12-13" }), TODAY)).toBe("later");
    expect(dueBucket(item({}), TODAY)).toBe("none");
    expect(kanbanColumns([], "scadenza", users, TODAY).every((c) => c.patch === null)).toBe(true);
  });

  it("per responsabile: non assegnati, poi persone attive per nome; i disattivati solo se hanno lavori", () => {
    expect(kanbanColumns([], "responsabile", users, TODAY).map((c) => c.title)).toEqual(["Non assegnati", "Anna", "Sara"]);
    const cols = kanbanColumns([item({ owner_id: 3 })], "responsabile", users, TODAY);
    expect(cols.map((c) => c.title)).toEqual(["Non assegnati", "Anna", "Ex collega", "Sara"]);
    expect(cols[0].patch).toEqual({ owner_id: null });
  });
});

describe("Gruppi della tabella", () => {
  it("per stato: prima in corso e fermi, poi da iniziare, gruppi vuoti nascosti", () => {
    const a = item({ status: "planned" });
    const b = item({ status: "in_progress" });
    const c = item({ status: "blocked" });
    const s = listSections([a, b, c], "stato", users, TODAY);
    expect(s.map((x) => x.key)).toEqual(["in_progress", "blocked", "planned"]);
  });

  it("per scadenza: i chiusi a parte, in fondo", () => {
    const late = item({ due_date: "2026-12-01" });
    const done = item({ status: "done", due_date: "2026-12-01", completed_at: "2026-12-02T10:00:00Z" });
    const s = listSections([late, done], "scadenza", users, TODAY);
    expect(s.map((x) => [x.key, x.items.map((i) => i.id)])).toEqual([
      ["late", [late.id]],
      ["closed", [done.id]],
    ]);
  });

  it("nessuno: un solo gruppo senza titolo; valori sconosciuti = per stato", () => {
    expect(listSections([item({})], "nessuno", users, TODAY)).toHaveLength(1);
    expect(parseListGroup("nessuno")).toBe("nessuno");
    expect(parseListGroup("boh")).toBe("stato");
  });
});
