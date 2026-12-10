// Configurazione degli schermi: valori mancanti, fuori limite o sbagliati non bloccano mai uno schermo.

import { describe, expect, it } from "vitest";
import { ApiError, type User } from "./api";
import { DEFAULT_DISPLAY, displayConfigError, parseDisplayConfig } from "./displayConfig";
import { apply, emptyReplica } from "./local/replica";

describe("configurazione degli schermi", () => {
  it("vuota o non valida: valori predefiniti", () => {
    expect(parseDisplayConfig(undefined)).toEqual(DEFAULT_DISPLAY);
    expect(parseDisplayConfig("non json")).toEqual(DEFAULT_DISPLAY);
    expect(parseDisplayConfig("[1,2]")).toEqual(DEFAULT_DISPLAY);
  });

  it("tiene ordine e scelte, corregge i valori fuori limite e aggiunge le pagine mancanti", () => {
    const c = parseDisplayConfig(
      JSON.stringify({
        pages: [
          { key: "oggi", on: true, seconds: 2 },
          { key: "settimana", on: false, seconds: 45 },
          { key: "sconosciuta", on: true },
          { key: "oggi", on: false },
        ],
        week: { days: "7", people: [3, "3", -1, 2.5, 5], unassigned: false, dayStart: 20, dayEnd: 9 },
        today: { columns: ["overdue", "nulla", "overdue"] },
        upcoming: { days: 500 },
        look: { theme: "light", scale: 300, clock: false },
        message: "  Manutenzione stasera  ",
        reload: 42,
      }),
    );
    expect(c.pages).toEqual([
      { key: "oggi", on: true, seconds: 30 },
      { key: "settimana", on: false, seconds: 45 },
      { key: "panoramica", on: true, seconds: 30 },
      { key: "scadenze", on: true, seconds: 30 },
      { key: "lavori", on: true, seconds: 30 },
    ]);
    expect(c.all.group).toBe("person");
    expect(parseDisplayConfig({ all: { group: "customer" } }).all.group).toBe("customer");
    expect(c.week).toEqual({ days: "7", people: [3, 5], unassigned: false, tasks: true, dayStart: 8, dayEnd: 19 });
    expect(c.today.columns).toEqual(["overdue"]);
    expect(c.upcoming.days).toBe(14);
    expect(c.look).toEqual({ theme: "light", scale: 100, clock: false });
    expect(c.message).toBe("Manutenzione stasera");
    expect(c.reload).toBe(42);
  });

  it("salvataggio: solo amministratori, oggetto JSON di al massimo 8000 caratteri (come il server)", () => {
    const admin: User = { id: 1, name: "Admin", email: "a@prova.test", role: "admin", title: "", capacity_hours: 40, active: true };
    const member: User = { ...admin, id: 2, role: "member" };
    const put = (me: User, value: string) => {
      const r = emptyReplica();
      r.me = me;
      try {
        apply(r, "PUT", "/settings", { display_config: value }, { me, newId: () => 1, now: "2026-12-03T08:00:00Z" });
        return r.settings.display_config ? 0 : -1;
      } catch (e) {
        return e instanceof ApiError ? e.status : -2;
      }
    };
    expect(put(admin, JSON.stringify({ message: "ciao" }))).toBe(0);
    expect(put(member, "{}")).toBe(403);
    expect(put(admin, "[]")).toBe(400);
    expect(put(admin, "{rotto")).toBe(400);
    expect(put(admin, JSON.stringify({ message: "x".repeat(8000) }))).toBe(400);
    expect(displayConfigError("{}")).toBeNull();
  });
});
