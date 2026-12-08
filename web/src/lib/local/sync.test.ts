// Test del motore di sincronizzazione con un server finto in memoria (fetch simulata) e IndexedDB in memoria.
// Coprono: sincronizzazione iniziale e incrementale, creazione offline con id temporanei, reinvio di una modifica
// dopo una risposta persa, modifiche rifiutate e cambio utente sullo stesso dispositivo.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { User, WorkItem } from "../api";

// ------------------------------------------------------------------ IndexedDB in memoria

const store = vi.hoisted(() => new Map<string, unknown>());
vi.mock("./idb", () => ({
  idbGet: async (k: string) => structuredClone(store.get(k)),
  idbSet: async (k: string, v: unknown) => void store.set(k, structuredClone(v)),
  idbClear: async () => store.clear(),
}));

// ------------------------------------------------------------------ server finto

const TABLES = ["projects", "milestones", "work_items", "tasks", "comments", "time_entries", "activity"] as const;

function user(id: number, name: string): User {
  return { id, name, email: `${name.toLowerCase()}@prova.test`, role: "admin", title: "", capacity_hours: 40, active: true };
}

class FakeServer {
  users = [user(1, "Anna"), user(2, "Bruno")];
  items = new Map<number, WorkItem>();
  log: { seq: number; id: number }[] = [];
  seq = 0;
  nextId = 100;
  sessions = new Map<string, number>();
  mutations = new Map<string, { status: number; body: unknown }>();
  requests: { method: string; path: string; mutation: string | null; body: unknown }[] = [];
  offline = false;
  /** La prossima modifica viene eseguita ma la risposta si perde (rete caduta). */
  loseNextResponse = false;
  /** Utenti le cui sessioni valgono come chiave di uno schermo in ufficio. */
  displayUsers = new Set<number>();
  screenConfig: string | null = null;
  screenReload = 0;

  addItem(fields: Partial<WorkItem>) {
    const id = this.nextId++;
    this.items.set(id, item(id, fields));
    this.log.push({ seq: ++this.seq, id });
    return id;
  }

  update(id: number, fields: Partial<WorkItem>) {
    this.items.set(id, { ...this.items.get(id)!, ...fields });
    this.log.push({ seq: ++this.seq, id });
  }

  titles() {
    return [...this.items.values()].map((i) => i.title).sort();
  }

  async fetch(input: string, init: RequestInit = {}): Promise<Response> {
    if (this.offline) throw new TypeError("Failed to fetch");
    const url = new URL(input, location.origin);
    const path = url.pathname.replace(/^\/api/, "");
    const method = init.method ?? "GET";
    const headers = new Headers(init.headers);
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    const mutation = headers.get("X-Mutation-Id");
    this.requests.push({ method, path: path + url.search, mutation, body });
    const who = this.sessions.get((headers.get("Authorization") ?? "").replace("Bearer ", ""));

    if (path === "/setup") return json({ needs_setup: false });
    if (path === "/auth/login") {
      const u = this.users.find((x) => x.email === body.email);
      if (!u) return json({ error: "Credenziali non valide" }, 401);
      const token = `sessione-${u.id}-${this.sessions.size}`;
      this.sessions.set(token, u.id);
      return json({ user: u, token });
    }
    if (!who) return json({ error: "Accesso richiesto" }, 401);
    if (path === "/sync") return json(this.syncResponse(Number(url.searchParams.get("since")), who));

    // Modifiche: una sola esecuzione per chiave e utente, come il middleware del server.
    const key = mutation ? `${who}:${mutation}` : null;
    const done = key && this.mutations.get(key);
    let res: { status: number; body: unknown };
    if (done) res = done;
    else {
      res = this.mutate(method, path, body, who);
      if (key) this.mutations.set(key, res);
    }
    if (this.loseNextResponse) {
      this.loseNextResponse = false;
      throw new TypeError("Failed to fetch");
    }
    return json(res.body, res.status);
  }

  mutate(method: string, path: string, body: Record<string, unknown>, who: number): { status: number; body: unknown } {
    if (method === "POST" && path === "/work-items") {
      if (!body.title) return { status: 400, body: { error: "Il campo titolo è obbligatorio" } };
      const id = this.addItem({ ...body, created_by: who } as Partial<WorkItem>);
      return { status: 200, body: this.items.get(id) };
    }
    const m = path.match(/^\/work-items\/(\d+)$/);
    if (m && method === "PATCH") {
      const id = Number(m[1]);
      if (!this.items.has(id)) return { status: 404, body: { error: "Elemento non trovato" } };
      this.update(id, body as Partial<WorkItem>);
      return { status: 200, body: this.items.get(id) };
    }
    return { status: 404, body: { error: "Non previsto dal server finto" } };
  }

  syncResponse(since: number, who: number) {
    const full = since <= 0 || since > this.seq;
    const changed = full ? [...this.items.keys()] : [...new Set(this.log.filter((l) => l.seq > since).map((l) => l.id))];
    const empty = { upsert: [], delete: [] };
    const changes: Record<string, unknown> = Object.fromEntries(TABLES.map((t) => [t, empty]));
    changes.work_items = {
      upsert: changed.filter((id) => this.items.has(id)).map((id) => this.items.get(id)),
      delete: full ? [] : changed.filter((id) => !this.items.has(id)),
    };
    changes.collaborators = empty;
    return {
      cursor: this.seq,
      full,
      server_time: "2026-12-03T08:00:00Z",
      me: this.users.find((u) => u.id === who),
      display: this.displayUsers.has(who),
      display_screen: this.displayUsers.has(who) ? { id: 7, config: this.screenConfig, reload: this.screenReload } : null,
      users: this.users,
      customers: [],
      categories: [],
      settings: {},
      changes,
    };
  }
}

function item(id: number, f: Partial<WorkItem>): WorkItem {
  return {
    id,
    title: "",
    description: "",
    category: "internal",
    status: "inbox",
    priority: "normal",
    owner_id: null,
    project_id: null,
    customer_id: null,
    start_date: null,
    due_date: null,
    start_time: null,
    due_time: null,
    estimate_hours: null,
    tags: [],
    created_by: null,
    created_at: "2026-12-03T08:00:00Z",
    updated_at: "2026-12-03T08:00:00Z",
    completed_at: null,
    actual_hours: 0,
    tasks_total: 0,
    tasks_done: 0,
    ...f,
  };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

// ------------------------------------------------------------------ preparazione

let server: FakeServer;
type Sync = typeof import("./sync");

/** Carica un'istanza nuova del motore (come all'apertura dell'app) con l'archivio locale attuale. */
async function openApp(): Promise<Sync> {
  vi.resetModules();
  const sync = await import("./sync");
  await sync.initSession();
  return sync;
}

async function loggedIn(email = "anna@prova.test"): Promise<Sync> {
  const sync = await openApp();
  expect(sync.getStatus().phase).toBe("login");
  await sync.login(email, "password-di-prova");
  return sync;
}

const titles = (sync: Sync) => sync.localGet<WorkItem[]>("/work-items?scope=all").map((i) => i.title).sort();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  store.clear();
  localStorage.clear();
  server = new FakeServer();
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) => server.fetch(input, init));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// ------------------------------------------------------------------ test

describe("sincronizzazione", () => {
  it("iniziale: scarica tutto dopo l'accesso", async () => {
    server.addItem({ title: "Firewall" });
    server.addItem({ title: "Backup" });
    const sync = await loggedIn();
    expect(sync.getStatus()).toMatchObject({ phase: "ready", online: true, pending: 0 });
    expect(titles(sync)).toEqual(["Backup", "Firewall"]);
    expect(server.requests.some((r) => r.path === "/sync?since=0")).toBe(true);
  });

  it("incrementale: chiede solo le novità dopo il cursore", async () => {
    const a = server.addItem({ title: "Firewall" });
    const sync = await loggedIn();
    const cursor = server.seq;
    server.update(a, { title: "Firewall DC Milano" });
    server.addItem({ title: "VPN" });
    server.requests = [];
    await sync.syncNow();
    expect(server.requests.map((r) => r.path)).toContain(`/sync?since=${cursor}`);
    expect(titles(sync)).toEqual(["Firewall DC Milano", "VPN"]);
  });

  it("riparte dalla copia locale salvata e dal suo cursore", async () => {
    server.addItem({ title: "Firewall" });
    await loggedIn();
    const cursor = server.seq;
    server.requests = [];
    const reopened = await openApp();
    await reopened.syncNow();
    expect(reopened.getStatus().phase).toBe("ready");
    expect(titles(reopened)).toEqual(["Firewall"]);
    // All'apertura si riparte dal cursore salvato, senza riscaricare tutto.
    const syncs = server.requests.map((r) => r.path).filter((p) => p.startsWith("/sync"));
    expect(syncs.length).toBeGreaterThan(0);
    expect(syncs.every((p) => p === `/sync?since=${cursor}`)).toBe(true);
  });
});

describe("modifiche offline", () => {
  it("creazione offline: l'id provvisorio diventa quello del server, anche nelle modifiche successive", async () => {
    const sync = await loggedIn();
    server.offline = true;
    const created = sync.localMutate<WorkItem>("POST", "/work-items", { title: "Nuovo offline" });
    expect(created.id).toBeLessThan(0);
    sync.localMutate("PATCH", `/work-items/${created.id}`, { title: "Nuovo offline (rinominato)" });
    await sync.syncNow();
    expect(sync.getStatus()).toMatchObject({ online: false, pending: 2 });
    expect(server.items.size).toBe(0);

    server.offline = false;
    await sync.syncNow();
    const real = sync.resolveTempId(created.id)!;
    expect(real).toBeGreaterThan(0);
    const sent = server.requests.filter((r) => r.method !== "GET" && r.path.startsWith("/work-items"));
    expect(sent.map((r) => `${r.method} ${r.path}`)).toEqual(["POST /work-items", `PATCH /work-items/${real}`]);
    expect(server.titles()).toEqual(["Nuovo offline (rinominato)"]);
    expect(sync.getStatus().pending).toBe(0);
    expect(sync.localGet<WorkItem[]>("/work-items?scope=all").map((i) => i.id)).toEqual([real]);
  });

  it("reinvio: se la risposta si perde, la modifica viene ripetuta con la stessa chiave e applicata una volta", async () => {
    const sync = await loggedIn();
    server.loseNextResponse = true;
    sync.localMutate("POST", "/work-items", { title: "Una volta sola" });
    await sync.syncNow();
    expect(sync.getStatus()).toMatchObject({ online: false, pending: 1 });
    await sync.syncNow();
    const posts = server.requests.filter((r) => r.method === "POST" && r.path === "/work-items");
    expect(posts).toHaveLength(2);
    expect(posts[0].mutation).toBeTruthy();
    expect(posts[1].mutation).toBe(posts[0].mutation);
    expect(server.titles()).toEqual(["Una volta sola"]);
    expect(titles(sync)).toEqual(["Una volta sola"]);
    expect(sync.getStatus().pending).toBe(0);
  });

  it("una modifica rifiutata dal server viene scartata e segnalata", async () => {
    const sync = await loggedIn();
    const id = server.addItem({ title: "Esiste" });
    await sync.syncNow();
    server.items.delete(id); // cancellato da un collega
    sync.localMutate("PATCH", `/work-items/${id}`, { title: "Modifica tardiva" });
    await sync.syncNow();
    expect(sync.getStatus().pending).toBe(0);
    expect(sync.getStatus().rejected).toHaveLength(1);
    expect(sync.getStatus().rejected[0]).toMatchObject({ method: "PATCH", status: 404 });
  });

  it("modifiche di gruppo: applicate insieme e inviate una per una; se una non è valida non ne parte nessuna", async () => {
    const a = server.addItem({ title: "Uno" });
    const b = server.addItem({ title: "Due" });
    const sync = await loggedIn();
    server.offline = true;
    sync.localMutateMany([
      { method: "PATCH", path: `/work-items/${a}`, body: { priority: "urgent" } },
      { method: "PATCH", path: `/work-items/${b}`, body: { priority: "urgent" } },
    ]);
    expect(sync.getStatus().pending).toBe(2);
    expect(sync.localGet<WorkItem[]>("/work-items").every((i) => i.priority === "urgent")).toBe(true);
    expect(() =>
      sync.localMutateMany([
        { method: "PATCH", path: `/work-items/${a}`, body: { title: "Cambiato" } },
        { method: "PATCH", path: `/work-items/${b}`, body: { status: "inesistente" } },
      ]),
    ).toThrow();
    expect(sync.getStatus().pending).toBe(2);
    expect(titles(sync)).toEqual(["Due", "Uno"]);
    server.offline = false;
    await sync.syncNow();
    expect([...server.items.values()].map((i) => i.priority)).toEqual(["urgent", "urgent"]);
  });

  it("le modifiche in coda restano dopo la chiusura dell'app e partono alla riapertura", async () => {
    const sync = await loggedIn();
    server.offline = true;
    sync.localMutate("POST", "/work-items", { title: "Salvato in coda" });
    await sync.syncNow();
    server.offline = false;
    const reopened = await openApp();
    expect(reopened.getStatus().pending).toBe(1);
    await reopened.syncNow();
    expect(server.titles()).toEqual(["Salvato in coda"]);
  });
});

describe("cambio utente sullo stesso dispositivo", () => {
  it("i dati e la coda del primo utente non passano al secondo", async () => {
    server.addItem({ title: "Condiviso" });
    const sync = await loggedIn("anna@prova.test");
    server.offline = true;
    sync.localMutate("POST", "/work-items", { title: "Bozza di Anna" });
    expect(sync.getStatus().pending).toBe(1);
    server.offline = false;

    // Sessione scaduta e accesso di un'altra persona sullo stesso dispositivo.
    server.sessions.clear();
    await sync.syncNow();
    expect(sync.getStatus().needsLogin).toBe(true);
    await sync.login("bruno@prova.test", "password-di-prova");

    expect(sync.getStatus()).toMatchObject({ phase: "ready", pending: 0 });
    expect(sync.localGet<User>("/auth/me").name).toBe("Bruno");
    expect(titles(sync)).toEqual(["Condiviso"]);
    // La bozza di Anna non è mai stata applicata sul server (l'unico tentativo, con la sessione scaduta, è stato respinto).
    expect(server.titles()).toEqual(["Condiviso"]);
  });

  it("lo stesso utente che rientra ritrova la sua coda e la invia", async () => {
    const sync = await loggedIn("anna@prova.test");
    server.offline = true;
    sync.localMutate("POST", "/work-items", { title: "Bozza di Anna" });
    server.offline = false;
    server.sessions.clear();
    await sync.syncNow();
    expect(sync.getStatus().needsLogin).toBe(true);
    await sync.login("anna@prova.test", "password-di-prova");
    expect(server.titles()).toEqual(["Bozza di Anna"]);
    expect(sync.getStatus().pending).toBe(0);
  });
});

describe("schermo in ufficio", () => {
  it("se la chiave dello schermo viene revocata, il dispositivo torna all'accesso senza dati", async () => {
    server.addItem({ title: "Visibile sullo schermo" });
    server.displayUsers.add(1);
    const sync = await loggedIn("anna@prova.test");
    expect(sync.getStatus().display).toBe(true);

    server.sessions.clear(); // chiave revocata
    await sync.syncNow();

    expect(sync.getStatus()).toMatchObject({ phase: "login", display: false, displayRevoked: true, needsLogin: false });
    expect(localStorage.getItem("ef_token")).toBeNull();
    expect(() => sync.localGet("/work-items")).toThrow();
    expect(store.size).toBe(0);

    // Riaprendo l'app non resta nulla della modalità schermo; un accesso normale funziona.
    const reopened = await openApp();
    expect(reopened.getStatus()).toMatchObject({ phase: "login", display: false });
    server.displayUsers.clear();
    await reopened.login("bruno@prova.test", "password-di-prova");
    expect(reopened.getStatus()).toMatchObject({ phase: "ready", display: false });
    expect(titles(reopened)).toEqual(["Visibile sullo schermo"]);
  });

  it("riceve le impostazioni proprie dello schermo e le aggiorna alla sincronizzazione", async () => {
    server.displayUsers.add(1);
    const sync = await loggedIn("anna@prova.test");
    expect(sync.localGet("/display-screen")).toEqual({ id: 7, config: null, reload: 0 });
    server.screenConfig = '{"look":{"theme":"light"}}';
    server.screenReload = 1;
    await sync.syncNow();
    expect(sync.localGet("/display-screen")).toEqual({ id: 7, config: '{"look":{"theme":"light"}}', reload: 1 });
  });

  it("si può scollegare il dispositivo a mano", async () => {
    server.displayUsers.add(1);
    const sync = await loggedIn("anna@prova.test");
    await sync.leaveDisplay();
    expect(sync.getStatus()).toMatchObject({ phase: "login", display: false, displayRevoked: false });
    expect(localStorage.getItem("ef_token")).toBeNull();
  });
});
