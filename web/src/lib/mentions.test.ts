import { describe, expect, it } from "vitest";
import { findMentions, mentionAt, mentioned, suggest } from "./mentions";

const users = [
  { id: 1, name: "Luca Ferri" },
  { id: 2, name: "Sara Moretti" },
  { id: 3, name: "Sara Bianchi" },
  { id: 4, name: "Nicolò Neri" },
];

describe("Menzioni", () => {
  it("nome intero, oppure solo il nome se è unico (come il server)", () => {
    expect(mentioned("@Luca Ferri puoi guardare?", users)).toEqual([1]);
    expect(mentioned("ciao @luca, e @Nicolò.", users)).toEqual([1, 4]);
    expect(mentioned("@Sara vedi tu", users)).toEqual([]);
    expect(mentioned("@Sara Bianchi e @sara moretti", users)).toEqual([3, 2]);
    expect(mentioned("scrivi a luca@ditta.it", users)).toEqual([]);
    expect(mentioned("@Lucas", users)).toEqual([]);
    expect(mentioned("@Luca @Luca Ferri", users)).toEqual([1]);
  });

  it("posizione per evidenziare", () => {
    expect(findMentions("ok @Luca Ferri!", users)).toEqual([{ start: 3, end: 14, id: 1 }]);
  });

  it("suggerimenti mentre si scrive", () => {
    expect(mentionAt("ciao @sa", 8)).toEqual({ start: 5, query: "sa" });
    expect(mentionAt("mail a x@sa", 11)).toBeNull();
    expect(suggest(users, "sa").map((u) => u.id)).toEqual([2, 3]);
    expect(suggest(users, "ferri").map((u) => u.id)).toEqual([1]);
  });
});
