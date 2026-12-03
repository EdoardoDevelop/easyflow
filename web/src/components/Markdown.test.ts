// Markdown leggero: blocchi corretti e link solo verso indirizzi sicuri (mai javascript:).

import { describe, expect, it } from "vitest";
import { isValidElement, type ReactElement } from "react";
import { inline, parseBlocks } from "./Markdown";

const links = (nodes: unknown[]) =>
  nodes.filter((n): n is ReactElement<{ href: string }> => isValidElement(n) && typeof (n.props as { href?: string }).href === "string").map((n) => n.props.href);

describe("Markdown", () => {
  it("riconosce blocchi di codice, elenchi, titoli e paragrafi", () => {
    const b = parseBlocks("# Intervento\nRiavviato il servizio:\n```bash\nsystemctl restart smbd\n```\n- controllato log\n- avvisato cliente\n\n1. uno\n2. due");
    expect(b.map((x) => x.kind)).toEqual(["heading", "para", "code", "list", "list"]);
    expect(b[2]).toMatchObject({ kind: "code", lang: "bash", text: "systemctl restart smbd" });
    expect(b[3]).toMatchObject({ ordered: false, items: ["controllato log", "avvisato cliente"] });
    expect(b[4]).toMatchObject({ ordered: true, items: ["uno", "due"] });
  });

  it("un blocco di codice non chiuso arriva fino alla fine", () => {
    expect(parseBlocks("```\nriga 1\nriga 2")).toEqual([{ kind: "code", lang: "", text: "riga 1\nriga 2" }]);
  });

  it("crea link solo per http, https e mailto", () => {
    const n = inline("vedi https://wiki.local/vpn, [doc](https://docs.local/a) e [x](javascript:alert(1)) oppure [m](mailto:it@prova.test)");
    expect(links(n)).toEqual(["https://wiki.local/vpn", "https://docs.local/a", "mailto:it@prova.test"]);
    expect(n.some((x) => typeof x === "string" && x.includes("javascript:"))).toBe(true);
  });

  it("il punto finale non fa parte dell'indirizzo", () => {
    expect(links(inline("Apri https://srv.local/pagina."))).toEqual(["https://srv.local/pagina"]);
  });

  it("codice in linea e grassetto", () => {
    const n = inline("IP `10.0.1.12` **urgente**");
    expect(n.filter(isValidElement).map((e) => (e as ReactElement).type)).toEqual(["code", "strong"]);
  });
});
