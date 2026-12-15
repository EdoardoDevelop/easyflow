import { describe, expect, it } from "vitest";
import type { CategoryDef } from "./api";
import { applyQuickOption, parseQuickOptions, suggestQuickOptions } from "./quickOptions";

const cats = [
  { key: "assistance", name: "Assistenza", archived: false },
  { key: "infra", name: "Infrastruttura", archived: false },
  { key: "dev", name: "Sviluppo", archived: false },
  { key: "old", name: "Vecchia", archived: true },
] as CategoryDef[];

describe("riga veloce con categoria e priorità", () => {
  it("riconosce categoria e priorità in qualsiasi ordine, anche solo l'inizio", () => {
    expect(parseQuickOptions("Talenti: cambio pc, infra, alta", cats)).toMatchObject({
      main: "Talenti: cambio pc",
      category: "infra",
      priority: "high",
      errors: [],
    });
    expect(parseQuickOptions("cambio pc, Urgente, Sviluppo", cats)).toMatchObject({ category: "dev", priority: "urgent", errors: [] });
    expect(parseQuickOptions("cambio pc", cats)).toMatchObject({ main: "cambio pc", errors: [], typing: null });
  });

  it("un pezzo sconosciuto, ambiguo o archiviato è un errore", () => {
    expect(parseQuickOptions("x, stampanti", cats).errors).toEqual(["«stampanti» non è una categoria né una priorità"]);
    expect(parseQuickOptions("x, vecchia", cats).errors).toHaveLength(1);
    expect(parseQuickOptions("x, alta, bassa", cats).errors).toEqual(["Più di una priorità: ne vale una sola"]);
  });

  it("suggerisce solo quello che manca e completa il pezzo", () => {
    expect(suggestQuickOptions("x, alta, ", cats).map((o) => o.label)).toEqual(["Assistenza", "Infrastruttura", "Sviluppo"]);
    expect(suggestQuickOptions("x, as", cats).map((o) => o.label)).toEqual(["Assistenza"]);
    expect(suggestQuickOptions("x senza virgola", cats)).toEqual([]);
    expect(applyQuickOption("Talenti: pc, inf", { kind: "category", key: "infra", label: "Infrastruttura" })).toBe(
      "Talenti: pc, infrastruttura",
    );
  });
});
