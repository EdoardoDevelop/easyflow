import { describe, expect, it } from "vitest";
import type { Activity, User, WorkItem } from "./api";
import { noticesFor } from "./notify";

const TODAY = "2026-12-08";
const users = [
  { id: 1, name: "Anna Rossi", active: true },
  { id: 2, name: "Bruno Verdi", active: true },
] as User[];
const item = (o: Partial<WorkItem>): WorkItem =>
  ({
    id: 10,
    title: "Firewall",
    status: "planned",
    priority: "normal",
    owner_id: 1,
    created_by: 2,
    due_date: null,
    collaborators: [],
    ...o,
  }) as WorkItem;
let next = 1;
const act = (o: Partial<Activity>): Activity =>
  ({
    id: next++,
    actor_id: 2,
    work_item_id: 10,
    project_id: null,
    action: "updated",
    detail: "",
    created_at: "2026-12-08T09:00:00Z",
    ...o,
  }) as Activity;

describe("Avvisi", () => {
  it("assegnazioni, commenti e cambi di stato degli altri; le proprie azioni no", () => {
    const n = noticesFor(
      [
        act({ action: "assigned", detail: "1" }),
        act({ action: "commented" }),
        act({ action: "status", detail: "blocked" }),
        act({ action: "commented", actor_id: 1 }),
        act({ action: "updated" }),
      ],
      [item({})],
      users,
      1,
      TODAY,
    );
    expect(n.map((x) => x.kind).sort()).toEqual(["assigned", "comment", "status"]);
    expect(n.find((x) => x.kind === "assigned")!.text).toBe("Bruno ti ha assegnato questo lavoro");
    expect(n.find((x) => x.kind === "status")!.text).toContain("«bloccato»");
  });

  it("menzione: avviso anche su lavori non propri, al posto di quello del commento", () => {
    const n = noticesFor(
      [act({ action: "commented" }), act({ action: "mentioned", detail: "1" }), act({ action: "mentioned", detail: "3" })],
      [item({ owner_id: 2 })],
      users,
      1,
      TODAY,
    );
    expect(n.map((x) => x.text)).toEqual(["Bruno ti ha menzionato in un commento"]);
  });

  it("niente avvisi sui lavori in cui non si è coinvolti", () => {
    const n = noticesFor([act({ action: "commented" })], [item({ owner_id: 2, created_by: 2 })], users, 1, TODAY);
    expect(n).toEqual([]);
  });

  it("promemoria del giorno: scaduti e in scadenza oggi, in cima", () => {
    const n = noticesFor(
      [act({ action: "commented" })],
      [item({ id: 10, due_date: TODAY }), item({ id: 11, due_date: "2026-12-01" }), item({ id: 12, due_date: "2026-12-20" })],
      users,
      1,
      TODAY,
    );
    expect(n[0]).toMatchObject({ kind: "due", text: "Hai 1 lavoro in scadenza oggi e 1 scaduto" });
  });
});
