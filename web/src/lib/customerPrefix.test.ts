import { describe, expect, it } from "vitest";
import type { Customer } from "./api";
import { parseCustomerPrefix } from "./customerPrefix";

const c = (id: number, name: string, archived = false) =>
  ({ id, name, archived, contact: "", email: "", phone: "", notes: "" }) as Customer;
const customers = [
  c(1, "Talenti Srl"),
  c(2, "Studio Rossi & Partners"),
  c(3, "Officine Bianchi S.p.A."),
  c(4, "Studio Verdi"),
  c(5, "Vecchio cliente", true),
];

describe("cliente all'inizio del testo", () => {
  it("riconosce il nome senza forma societaria, maiuscole o accenti", () => {
    expect(parseCustomerPrefix("Talenti: cambio telefono interno 200", customers)).toMatchObject({
      kind: "customer",
      customer: { id: 1 },
      title: "Cambio telefono interno 200",
    });
    expect(parseCustomerPrefix("officine bianchi: toner stampante", customers)).toMatchObject({ customer: { id: 3 } });
    expect(parseCustomerPrefix("TALENTI SRL:  reset password Anna", customers)).toMatchObject({
      customer: { id: 1 },
      title: "Reset password Anna",
    });
  });

  it("accetta l'inizio del nome solo se indica un cliente solo", () => {
    expect(parseCustomerPrefix("Studio Rossi: VPN", customers)).toMatchObject({ customer: { id: 2 } });
    expect(parseCustomerPrefix("Studio: VPN", customers)).toEqual({ kind: "none" });
  });

  it("nome sconosciuto e breve: si propone di creare il cliente", () => {
    expect(parseCustomerPrefix("Ferrari: nuovo router", customers)).toEqual({ kind: "unknown", name: "Ferrari", title: "Nuovo router" });
  });

  it("non tocca testi che non iniziano con un cliente", () => {
    for (const t of [
      "Cambio telefono interno 200",
      "https://wiki.local: pagina",
      "ore 9: riunione",
      "Nota per il turno di domani: chiamare",
      "Talenti:senza spazio",
    ]) {
      expect(parseCustomerPrefix(t, customers)).toEqual({ kind: "none" });
    }
  });

  it("ritrova anche un cliente archiviato invece di proporre un doppione", () => {
    expect(parseCustomerPrefix("Vecchio cliente: x", customers)).toMatchObject({ kind: "customer", customer: { id: 5 } });
  });
});
