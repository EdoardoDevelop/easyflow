import { describe, expect, it } from "vitest";
import { emailsIn, replyAllCc, type DeskArticle } from "./zammad";

const art = (p: Partial<DeskArticle>): DeskArticle => ({
  id: 1,
  from: "",
  to: "",
  cc: "",
  sender: "Customer",
  kind: "email",
  internal: false,
  created_at: "",
  subject: "",
  text: "",
  attachments: [],
  time_unit: null,
  ...p,
});

describe("rispondi a tutti", () => {
  it("estrae gli indirizzi da elenchi con i nomi", () => {
    expect(emailsIn('"Rossi, Mario" <Mario.Rossi@Cliente.it>; b@y.it, (c@z.com)')).toEqual(["mario.rossi@cliente.it", "b@y.it", "c@z.com"]);
  });

  it("mette in copia A e Cc dell'ultima email del cliente, tolti mittente, assistenza e agenti", () => {
    const cc = replyAllCc({
      reply_to: "Mario Rossi <mario@cliente.it>",
      own_addresses: ["Assistenza@Easytech.it"],
      articles: [
        art({ id: 1, from: "Mario Rossi <mario@cliente.it>", to: "assistenza@easytech.it", cc: "vecchio@cliente.it" }),
        art({ id: 2, sender: "Agent", from: "EasyTech <supporto@easytech.it>", to: "mario@cliente.it" }),
        art({
          id: 3,
          from: "Mario Rossi <mario@cliente.it>",
          to: "supporto@easytech.it, Anna <anna@cliente.it>",
          cc: "assistenza@easytech.it; it@cliente.it, anna@cliente.it",
        }),
        art({ id: 4, internal: true, kind: "note", cc: "nota@cliente.it" }),
      ],
    });
    expect(cc).toEqual(["anna@cliente.it", "it@cliente.it"]);
  });

  it("niente email del cliente: nessuno in copia", () => {
    expect(replyAllCc({ reply_to: "", articles: [art({ kind: "phone", cc: "x@y.it" })] })).toEqual([]);
  });
});
