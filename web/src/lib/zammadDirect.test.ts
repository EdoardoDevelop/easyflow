// Ticket di Zammad a server spento: le trasformazioni danno le stesse righe del server (gli stessi casi dei test di
// server/src/zammad_desk.rs e zammad.rs) e `net()` ripiega su Zammad solo per errori di rete.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./local/idb", () => ({ idbGet: async () => undefined, idbSet: async () => undefined, idbClear: async () => undefined }));

import { ApiError } from "./api";
import { net } from "./local/sync";
import {
  articles,
  buildDetail,
  directAccess,
  disableDirect,
  enableDirect,
  filesJson,
  historyLines,
  htmlToText,
  isClosed,
  linkedByNumber,
  ownersAllowed,
  replyAddress,
  rows,
  setZammadFetch,
  stateKind,
  statesAllowed,
  textHtml,
  ticketsFrom,
  validAddresses,
  zammadDirect,
  type Meta,
} from "./zammadDirect";

const meta: Meta = {
  states: [
    { id: 1, name: "new", kind: "new" },
    { id: 2, name: "open", kind: "open" },
    { id: 3, name: "pending reminder", kind: "pending" },
    { id: 4, name: "closed", kind: "closed" },
    { id: 5, name: "merged", kind: "hidden" },
  ],
  priorities: [
    { id: 2, name: "2 normal" },
    { id: 3, name: "3 high" },
  ],
};

const VIEW = {
  index: { tickets: [{ id: 8 }, { id: 7 }] },
  assets: {
    Ticket: {
      "7": {
        id: 7,
        number: "31007",
        title: "VPN",
        state_id: 2,
        priority_id: 3,
        owner_id: 1,
        customer_id: 70,
        group_id: 1,
        escalation_at: "2020-01-01T00:00:00Z",
        article_count: 3,
        updated_at: "x",
      },
      "8": {
        id: 8,
        number: "31008",
        title: "Stampante",
        state_id: 3,
        priority_id: 2,
        owner_id: 5,
        customer_id: 70,
        organization_id: 9,
        group_id: 1,
        escalation_at: "2020-01-01T00:00:00Z",
      },
    },
    User: { "70": { firstname: "Mario", lastname: "Rossi" }, "5": { firstname: "Edo", lastname: "M" } },
    Organization: { "9": { name: "Talenti" } },
    Group: { "1": { name: "Assistenza" } },
  },
};

const RAW_ARTICLES = [
  {
    id: 2,
    from: "Mario <m@x.it>",
    sender: "Customer",
    type: "email",
    internal: false,
    content_type: "text/html",
    body: '<p>Ecco la foto</p><img src="cid:abc@x"><img src="https://tracker.example/p.gif">',
    attachments: [
      { id: 11, filename: "foto.png", size: "2048", preferences: { "Content-Type": "image/png", "Content-ID": "<abc@x>" } },
      { id: 12, filename: "log.txt", size: 10, preferences: { "Mime-Type": "text/plain; charset=utf-8" } },
    ],
  },
  { id: 1, from: "Agente", sender: "Agent", type: "note", internal: true, content_type: "text/plain", body: "a < b", time_unit: "15" },
];

describe("trasformazioni come il server", () => {
  it("tipi di stato", () => {
    expect(stateKind("pending reminder")).toBe("pending");
    expect(stateKind("In attesa di chiusura")).toBe("pending");
    expect(stateKind("new")).toBe("new");
    expect(stateKind("closed")).toBe("closed");
    expect(stateKind("merged")).toBe("hidden");
    expect(stateKind("open")).toBe("open");
    expect(stateKind("in lavorazione")).toBe("open");
  });

  it("elenco di una vista", () => {
    const r = rows(VIEW, VIEW.index.tickets, meta);
    expect(r.map((x) => x.id)).toEqual([8, 7]);
    expect([r[0].who, r[0].owner, r[0].kind, r[0].escalated]).toEqual(["Talenti", "Edo M", "pending", false]);
    expect([r[1].who, r[1].owner, r[1].priority, r[1].escalated]).toEqual(["Mario Rossi", "", "3 high", true]);
    expect(r[1]).toEqual({
      id: 7,
      number: "31007",
      title: "VPN",
      who: "Mario Rossi",
      customer: "Mario Rossi",
      state: "open",
      kind: "open",
      priority: "3 high",
      priority_id: 3,
      owner: "",
      owner_id: 1,
      group: "Assistenza",
      created_at: "",
      updated_at: "x",
      articles: 3,
      escalated: true,
      work_item_id: null,
    });
  });

  it("messaggi con immagini e allegati", () => {
    const a = articles(RAW_ARTICLES);
    expect(a[0].id).toBe(1);
    expect(a[0].text).toBe("a < b");
    expect(a[0].time_unit).toBe(15);
    expect(a[1].text).toBe("Ecco la foto\n\n[[img:11]]\n\n[immagine]");
    expect(a[1].attachments.map((f) => [f.id, f.inline, f.mime, f.size])).toEqual([
      [11, true, "image/png", 2048],
      [12, false, "text/plain", 10],
    ]);
    expect(replyAddress(a, RAW_ARTICLES)).toBe("Mario <m@x.it>");
  });

  it("responsabili e stati ammessi", () => {
    const all = { form_meta: { dependencies: { group_id: { "1": { owner_id: ["5", 6, 1] } } }, filter: { state_id: [1, 2, 4] } } };
    expect(ownersAllowed(all, 1)).toEqual([5, 6]);
    expect(ownersAllowed(all, 2)).toEqual([]);
    expect(statesAllowed(all, meta.states, 3).map((o) => o.id)).toEqual([1, 2, 3, 4]);
    expect(statesAllowed({}, meta.states, 2).map((o) => o.id)).toEqual([1, 2, 3, 4]);
  });

  it("testo come HTML, indirizzi e allegati in uscita", () => {
    expect(textHtml(" a <b> & c\nriga ")).toBe("a &lt;b&gt; &amp; c<br>riga");
    expect(validAddresses("a@b.it, c@d.it")).toBe(true);
    expect(validAddresses("")).toBe(true);
    expect(validAddresses("non è un indirizzo")).toBe(false);
    const f = filesJson([{ name: "../x.txt", mime: "", data: btoa("ciao") }]);
    expect(f[0].filename).toBe("..x.txt");
    expect(f[0]["mime-type"]).toBe("application/octet-stream");
    expect(() => filesJson([{ name: "a", data: "%%%" }])).toThrow("non leggibile");
  });

  it("cronologia in italiano", () => {
    const h = historyLines({
      history: [
        { type: "created", object: "Ticket", created_by_id: 5, created_at: "1" },
        { type: "updated", object: "Ticket", attribute: "state", value_from: "new", value_to: "open", created_by_id: 5, created_at: "2" },
        { type: "added", object: "Ticket", attribute: "tag", value_to: "vip", created_by_id: 5, created_at: "3" },
        { type: "notification", object: "Ticket", created_at: "4" },
      ],
      assets: { User: { "5": { firstname: "Edo", lastname: "M" } } },
    });
    expect(h.map((l) => l.what)).toEqual(["ha aggiunto il tag «vip»", "stato: new → open", "ha creato il ticket"]);
    expect(h[0].who).toBe("Edo M");
  });

  it("testo dai messaggi HTML", () => {
    const html =
      "<div>Buongiorno,<br>la stampante &egrave; ferma &amp; non stampa.</div><p>Grazie</p><style>p{color:red}</style><ul><li>uno</li><li>due</li></ul>";
    expect(htmlToText(html)).toBe("Buongiorno,\nla stampante è ferma & non stampa.\n\nGrazie\n\n- uno\n- due");
    expect(htmlToText("a&nbsp;b &#233; &#xE8; &lt;x&gt;")).toBe("a b é è <x>");
    expect(htmlToText("<p></p><p></p>ciao<br><br><br><br>fine")).toBe("ciao\n\nfine");
    expect(htmlToText("3 < 4 e niente tag")).toBe("3 < 4 e niente tag");
  });

  it("ticket nei due formati della ricerca", () => {
    const expanded = [
      {
        id: 5,
        number: "31045",
        title: "Stampante",
        state: "open",
        priority: "3 high",
        organization_id: 9,
        organization: "Talenti Srl",
        customer: "mario@talenti.it",
        updated_at: "2026-12-09T10:00:00Z",
      },
    ];
    const t = ticketsFrom(expanded)[0];
    expect([t.id, t.number, t.state, t.org_id, t.org_name, t.customer]).toEqual([5, "31045", "open", 9, "Talenti Srl", "mario@talenti.it"]);
    const withAssets = {
      tickets: [5],
      assets: {
        Ticket: {
          "5": {
            id: 5,
            number: 31045,
            title: "Stampante",
            state_id: 2,
            priority_id: 1,
            organization_id: 9,
            customer_id: 3,
            updated_at: "x",
          },
        },
        TicketState: { "2": { name: "closed" } },
        TicketPriority: { "1": { name: "1 low" } },
        Organization: { "9": { name: "Talenti Srl" } },
        User: { "3": { firstname: "Mario", lastname: "Rossi" } },
      },
    };
    const u = ticketsFrom(withAssets)[0];
    expect([u.number, u.state, u.priority, u.org_name, u.customer]).toEqual(["31045", "closed", "1 low", "Talenti Srl", "Mario Rossi"]);
    expect(isClosed(u.state)).toBe(true);
    expect(isClosed("pending reminder")).toBe(false);
  });

  it("dettaglio del ticket: responsabili, gruppi, risposta", () => {
    const all = {
      assets: {
        Ticket: {
          "7": {
            id: 7,
            number: "31007",
            title: "VPN",
            state_id: 2,
            priority_id: 3,
            owner_id: 9,
            customer_id: 70,
            organization_id: 4,
            group_id: 1,
            time_unit: "30.5",
            escalation_at: "2999-01-01T00:00:00Z",
          },
        },
        User: { "70": { firstname: "Mario", lastname: "Rossi", email: "m@x.it", mobile: "333" }, "5": { firstname: "Edo", lastname: "M" } },
        Organization: { "4": { name: "Talenti" } },
        Group: { "1": { name: "Assistenza" } },
      },
      form_meta: { dependencies: { group_id: { "1": { owner_id: [5, 6] }, "2": { owner_id: [] } } }, filter: { state_id: [1, 2, 4] } },
    };
    const d = buildDetail(
      "https://z.example",
      7,
      all,
      RAW_ARTICLES,
      meta,
      5,
      ["vip"],
      [{ id: 6, name: "Anna B" }],
      [{ id: 2, name: "Vendite" }],
      42,
    );
    expect(d.owners.map((o) => [o.id, o.name])).toEqual([
      [1, "— nessuno —"],
      [9, "#9"],
      [6, "Anna B"],
      [5, "Edo M"],
    ]);
    expect(d.groups).toEqual([
      { id: 1, name: "Assistenza" },
      { id: 2, name: "Vendite" },
    ]);
    expect([d.group, d.org, d.org_id, d.url, d.time_unit, d.escalated, d.work_item_id, d.me]).toEqual([
      "Assistenza",
      "Talenti",
      4,
      "https://z.example/#ticket/zoom/7",
      30.5,
      false,
      42,
      5,
    ]);
    expect(d.customer).toEqual({ id: 70, name: "Mario Rossi", email: "m@x.it", phone: "333" });
    expect(d.reply_to).toBe("Mario <m@x.it>");
    expect(d.states.map((s) => s.id)).toEqual([1, 2, 4]);
    expect(d.articles.map((a) => a.id)).toEqual([1, 2]);
  });

  it("lavori collegati dal riferimento esterno della copia locale", () => {
    const m = linkedByNumber([
      { id: 3, external_ref: "Zammad #31007" },
      { id: 4, external_ref: "altro" },
      { id: -1, external_ref: "Zammad #1" },
      { id: 5, external_ref: null },
    ]);
    expect([...m]).toEqual([["31007", 3]]);
  });
});

// ------------------------------------------------------------------ dalla rete: server spento, Zammad finto

describe("ripiego su Zammad a server spento", () => {
  const calls: string[] = [];
  let serverDown = true;

  beforeEach(() => {
    calls.length = 0;
    serverDown = true;
    localStorage.clear();
    vi.stubGlobal("fetch", async () => {
      if (serverDown) throw new TypeError("Failed to fetch");
      return new Response(JSON.stringify({ error: "Vista non valida" }), { status: 400 });
    });
    setZammadFetch(async (url, init) => {
      const u = new URL(url);
      calls.push(`${init.method} ${u.pathname}${u.search}`);
      expect((init.headers as Record<string, string>).Authorization).toBe("Token token=token-di-prova-finto");
      const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
      if (u.pathname === "/api/v1/users/me") return json({ id: 5, firstname: "Edo", lastname: "M" });
      if (u.pathname === "/api/v1/ticket_states")
        return json([
          { id: 2, name: "open", state_type: "open" },
          { id: 3, name: "pending reminder", state_type: "pending reminder" },
        ]);
      if (u.pathname === "/api/v1/ticket_priorities")
        return json([
          { id: 2, name: "2 normal" },
          { id: 3, name: "3 high" },
        ]);
      if (u.pathname === "/api/v1/ticket_overviews" && u.searchParams.get("view")) return json(VIEW);
      if (u.pathname === "/api/v1/ticket_overviews") return json([{ link: "my_assigned", name: "My Assigned", count: 2 }]);
      return new Response(JSON.stringify({ error: "sconosciuto" }), { status: 422 });
    });
  });

  afterEach(() => {
    setZammadFetch(null);
    vi.unstubAllGlobals();
    disableDirect();
  });

  it("senza accesso diretto resta l'errore di rete", async () => {
    await expect(net("GET", "/zammad/desk/overviews")).rejects.toThrow("Server non raggiungibile");
    expect(calls).toEqual([]);
  });

  it("con l'accesso diretto le viste arrivano da Zammad nella forma del server", async () => {
    const acc = await enableDirect("https://z.example/", "token-di-prova-finto");
    expect([acc.url, acc.me, acc.name]).toEqual(["https://z.example", 5, "Edo M"]);
    expect(directAccess()?.url).toBe("https://z.example");

    expect(await net("GET", "/zammad/desk/overviews")).toEqual({
      overviews: [{ link: "my_assigned", name: "My Assigned", count: 2 }],
      url: "https://z.example",
    });
    const v = await net<{ tickets: { id: number; kind: string; owner: string }[]; me: number }>(
      "GET",
      "/zammad/desk/overviews/my_assigned",
    );
    expect(v.me).toBe(5);
    expect(v.tickets.map((t) => [t.id, t.kind, t.owner])).toEqual([
      [8, "pending", "Edo M"],
      [7, "open", ""],
    ]);
    expect(await net("GET", "/zammad/status")).toMatchObject({ url: "https://z.example", connected: true, name: "Edo M" });
  });

  it("errori di Zammad e operazioni che richiedono il server", async () => {
    await enableDirect("https://z.example", "token-di-prova-finto");
    await expect(net("POST", "/zammad/import", { ticket_id: 7 })).rejects.toThrow("Serve il server EasyFlow");
    await expect(net("POST", "/zammad/desk/tickets/7/tags", { tag: "vip" })).rejects.toThrow(
      "Zammad ha risposto con un errore (422): sconosciuto",
    );
    await expect(zammadDirect("GET", "/zammad/desk/overviews/non valida")).rejects.toThrow("Vista non valida");
  });

  it("un errore HTTP del server non passa a Zammad", async () => {
    await enableDirect("https://z.example", "token-di-prova-finto");
    serverDown = false;
    calls.length = 0;
    const e = await net("GET", "/zammad/desk/overviews/x").catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect((e as ApiError).status).toBe(400);
    expect(calls).toEqual([]);
  });

  it("indirizzo e token vengono verificati prima di salvarli", async () => {
    await expect(enableDirect("http://z.example", "token-di-prova-finto")).rejects.toThrow("https://");
    await expect(enableDirect("https://z.example", "corto")).rejects.toThrow("Token di Zammad non valido");
    expect(directAccess()).toBeNull();
  });
});
