import { describe, expect, it } from "vitest";
import type { WorkItem } from "./api";
import { myDayView } from "./myDay";

const TODAY = "2026-12-05";
const ME = 1;
let next = 1;
const item = (o: Partial<WorkItem>): WorkItem =>
  ({
    id: next++,
    title: "x",
    status: "planned",
    priority: "normal",
    owner_id: ME,
    due_date: null,
    completed_at: null,
    collaborators: [],
    ...o,
  }) as WorkItem;

describe("la mia giornata", () => {
  it("divide scelti di oggi, completati, rimasti e suggerimenti", () => {
    const today = item({ priority: "low" });
    const urgent = item({ priority: "urgent" });
    const closed = item({
      status: "done",
      completed_at: "2026-12-05T09:00:00Z",
    });
    const old = item({});
    const oldClosed = item({ status: "done" });
    const late = item({ due_date: "2026-12-01" });
    const running = item({ status: "in_progress" });
    const farAway = item({ due_date: "2027-01-10" });
    const someoneElse = item({ owner_id: 2, due_date: "2026-12-01" });
    const v = myDayView(
      [today, urgent, closed, old, oldClosed, late, running, farAway, someoneElse],
      [
        { work_item_id: today.id, day: TODAY },
        { work_item_id: urgent.id, day: TODAY },
        { work_item_id: closed.id, day: TODAY },
        { work_item_id: old.id, day: "2026-12-04" },
        { work_item_id: oldClosed.id, day: "2026-12-04" },
      ],
      ME,
      TODAY,
    );
    expect(v.open.map((i) => i.id)).toEqual([urgent.id, today.id]);
    expect(v.done.map((i) => i.id)).toEqual([closed.id]);
    expect(v.leftover.map((i) => i.id)).toEqual([old.id]);
    // Solo propri, aperti, non già scelti: scaduti prima, poi in corso; non quelli lontani o di altri.
    expect(v.suggested.map((i) => i.id)).toEqual([late.id, running.id]);
  });
});
