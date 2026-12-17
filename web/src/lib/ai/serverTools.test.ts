import { afterEach, describe, expect, it, vi } from "vitest";
import type { User } from "../api";
import { execTool } from "./agent";
import { DEFAULT_PREFS } from "./prefs";
import { loadServerTools } from "./serverTools";
import { toolsFor } from "./tools";

const me = { id: 1, name: "Anna" } as User;

const LIST = [
  {
    name: "crea_progetto",
    title: "Crea un progetto",
    inputSchema: { type: "object", properties: { nome: { type: "string" } }, required: ["nome"] },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: "modifica_ore",
    inputSchema: { type: "object", properties: { id: { type: "integer" }, elimina: { type: "boolean" } }, required: ["id"] },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  { name: "panoramica", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
  // Uguali a strumenti nostri: restano i nostri.
  { name: "crea_lavoro", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: false } },
  { name: "aggiungi_commento", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: false } },
];

function mockServer() {
  const calls: { method: string; params: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toMatch(/\/mcp$/);
      const msg = JSON.parse(String(init.body));
      calls.push({ method: msg.method, params: msg.params });
      const result =
        msg.method === "tools/list"
          ? { tools: LIST }
          : { content: [{ type: "text", text: JSON.stringify({ ok: msg.params.name }) }], isError: false };
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }), { status: 200 });
    }),
  );
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("strumenti del server nel ponte", () => {
  it("si aggiungono ai nostri senza doppioni e rispettano la modalità", async () => {
    mockServer();
    const extra = await loadServerTools();
    const all = toolsFor("confirm", DEFAULT_PREFS.sources, false, extra).map((t) => t.name);
    expect(all).toContain("crea_progetto");
    expect(all).toContain("panoramica");
    expect(all.filter((n) => n === "crea_lavoro")).toHaveLength(1);
    expect(all).not.toContain("aggiungi_commento");
    const advise = toolsFor("advise", DEFAULT_PREFS.sources, false, extra).map((t) => t.name);
    expect(advise).toContain("panoramica");
    expect(advise).not.toContain("crea_progetto");
  });

  it("senza server usa l'elenco dell'ultima volta", async () => {
    mockServer();
    await loadServerTools();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.reject(new Error("offline"))),
    );
    expect((await loadServerTools()).map((t) => t.name)).toContain("crea_progetto");
  });

  it("le eliminazioni chiedono sempre conferma, anche in «Fa da solo»", async () => {
    const calls = mockServer();
    const tools = toolsFor("auto", DEFAULT_PREFS.sources, false, await loadServerTools());
    const confirm = vi.fn(async () => false);
    const r = await execTool(tools, "modifica_ore", { id: 5, elimina: true }, me, "auto", confirm);
    expect(confirm).toHaveBeenCalledOnce();
    expect(r.outcome).toBe("refused");
    expect(calls.some((c) => c.method === "tools/call")).toBe(false);

    const ok = await execTool(tools, "crea_progetto", { nome: "Sito" }, me, "auto", confirm);
    expect(confirm).toHaveBeenCalledOnce();
    expect(ok.outcome).toBe("done");
    expect(JSON.parse(ok.text)).toEqual({ ok: "crea_progetto" });
  });
});

describe("ticket", () => {
  const detail = {
    id: 7,
    number: "1007",
    title: "Stampante",
    reply_to: "Mario Rossi <mario@cliente.it>",
    own_addresses: ["assistenza@noi.it"],
    work_item_id: null,
    states: [{ id: 2, name: "aperto" }],
    priorities: [],
    owners: [],
    articles: [
      {
        sender: "Customer",
        internal: false,
        kind: "email",
        from: "mario@cliente.it",
        to: "assistenza@noi.it",
        cc: "luca@cliente.it",
        text: "",
      },
    ],
  };

  it("l'email al cliente chiede sempre conferma con i destinatari", async () => {
    const sent: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        if (init?.method === "POST") sent.push(JSON.parse(String(init.body)));
        expect(String(url)).toContain("/zammad/desk/tickets/7");
        return new Response(JSON.stringify(detail), { status: 200 });
      }),
    );
    const tools = toolsFor("auto", DEFAULT_PREFS.sources);
    const confirm = vi.fn(async () => true);
    const r = await execTool(
      tools,
      "rispondi_ticket",
      { id: 7, tipo: "email", testo: "Risolto", rispondi_a_tutti: true },
      me,
      "auto",
      confirm,
    );
    expect(r.isError).toBe(false);
    expect(confirm).toHaveBeenCalledOnce();
    expect(String((confirm.mock.calls[0] as unknown[])[0])).toContain("mario@cliente.it, in copia a luca@cliente.it");
    expect(sent).toEqual([expect.objectContaining({ kind: "email", to: "mario@cliente.it", cc: "luca@cliente.it", text: "Risolto" })]);

    const note = await execTool(tools, "rispondi_ticket", { id: 7, tipo: "note", testo: "Visto" }, me, "auto", confirm);
    expect(note.isError).toBe(false);
    expect(confirm).toHaveBeenCalledOnce();
  });
});
