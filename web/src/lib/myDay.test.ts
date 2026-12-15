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
    // Il proprio scaduto entra da solo nella giornata; quello di un altro no.
    expect(v.open.map((i) => i.id)).toEqual([late.id, urgent.id, today.id]);
    expect([...v.pressing]).toEqual([late.id]);
    expect(v.done.map((i) => i.id)).toEqual([closed.id]);
    expect(v.leftover.map((i) => i.id)).toEqual([old.id]);
    // Solo propri, aperti, non già nella giornata: gli in corso; non quelli lontani o di altri.
    expect(v.suggested.map((i) => i.id)).toEqual([running.id]);
  });

  it("mette da soli i propri lavori nel calendario di oggi", () => {
    const span = item({ start_date: "2026-12-04", due_date: "2026-12-06" });
    const onlyStart = item({ start_date: TODAY });
    const onlyDue = item({ due_date: TODAY });
    const tomorrow = item({ start_date: "2026-12-06" });
    const doneToday = item({ start_date: TODAY, status: "done", completed_at: "2026-12-05T10:00:00" });
    const notMine = item({ owner_id: 2, start_date: TODAY });
    const alsoChosen = item({ start_date: TODAY });
    const leftOver = item({ start_date: TODAY });
    const v = myDayView(
      [span, onlyStart, onlyDue, tomorrow, doneToday, notMine, alsoChosen, leftOver],
      [
        { work_item_id: alsoChosen.id, day: TODAY },
        { work_item_id: leftOver.id, day: "2026-12-04" },
      ],
      ME,
      TODAY,
    );
    expect(v.open.map((i) => i.id).sort()).toEqual([span.id, onlyStart.id, onlyDue.id, alsoChosen.id, leftOver.id].sort());
    expect([...v.fromCalendar].sort()).toEqual([span.id, onlyStart.id, onlyDue.id, doneToday.id, leftOver.id].sort());
    expect(v.done.map((i) => i.id)).toEqual([doneToday.id]);
    expect(v.leftover).toEqual([]);
    expect(v.suggested.map((i) => i.id)).not.toContain(onlyDue.id);
  });
});
