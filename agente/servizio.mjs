// EasyFlow's agent: the assistant's engines (Claude Code, Antigravity) with
// each person's own account, adapted from EasyMemory's (agente/servizio.mjs).
// One TCP connection per turn, from EasyFlow only (no published port; a
// shared secret on top). Request: one JSON line. Answer: JSON lines
// (`sessione`, `testo`, `passo`, `fine`) until the turn ends; EasyFlow closing
// the connection stops the turn. EasyFlow's data come through its MCP server
// (server/src/agente.rs), with a token valid for one turn.
//
// Each person has a home of their own (the engine's sessions) and a folder per
// conversation. The account's token arrives with each turn and lives only in
// the engine's environment: never written, never logged.

import net from "node:net";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, readdirSync, statSync, chownSync, chmodSync, lstatSync } from "node:fs";
import { randomBytes, createHash } from "node:crypto";
import { join } from "node:path";
import { timingSafeEqual } from "node:crypto";

const LAVORO = process.env.LAVORO || "/lavoro";

// ---------- one system user per person ----------
// The service runs as root (reachable only from EasyFlow, with the secret)
// and starts every engine as the person's own user: a person's turn cannot
// read another person's folders, temporary files or running engines (their
// tokens live in the process environment). /lavoro is root's, 711.

const PROPRIO = typeof process.getuid === "function" && process.getuid() === 0;

function uidDi(persona) {
  return 20000 + (createHash("sha256").update(String(persona)).digest().readUInt32BE(0) % 40000);
}

function possiedi(p, uid) {
  if (PROPRIO) chownSync(p, uid, uid);
}

/// Everything under a person's folder to their user (after the move to one
/// user per person, or a folder made by an older version).
function possiediTutto(p, uid) {
  if (!PROPRIO) return;
  const st = lstatSync(p);
  if (st.isSymbolicLink()) return;
  chownSync(p, uid, uid);
  if (st.isDirectory()) for (const n of readdirSync(p)) possiediTutto(join(p, n), uid);
}

/// The person's place: { uid, casa, tmp, cartella } with the folders made
/// and owned by the person's user, 700.
function posto(persona, conversazione) {
  const uid = uidDi(persona);
  if (PROPRIO) {
    mkdirSync(LAVORO, { recursive: true });
    chownSync(LAVORO, 0, 0);
    chmodSync(LAVORO, 0o711);
  }
  const base = join(LAVORO, persona);
  mkdirSync(base, { recursive: true, mode: 0o700 });
  if (PROPRIO && statSync(base).uid !== uid) possiediTutto(base, uid);
  chmodSync(base, 0o700);
  const fai = (...parti) => {
    let p = base;
    for (const x of parti) {
      p = join(p, x);
      if (!existsSync(p)) {
        mkdirSync(p, { mode: 0o700 });
        possiedi(p, uid);
      }
    }
    return p;
  };
  return { uid, casa: fai("casa"), tmp: fai("tmp"), cartella: conversazione ? fai("conversazioni", conversazione) : null };
}

/// spawn's options for the person's user.
const come = (uid) => (PROPRIO ? { uid, gid: uid } : {});

/// A temporary home for a login, owned by the person's user.
function casaAccesso(persona) {
  const uid = uidDi(persona || "accesso");
  const dir = join(LAVORO, "accessi");
  mkdirSync(dir, { recursive: true });
  if (PROPRIO) { chownSync(dir, 0, 0); chmodSync(dir, 0o711); }
  const casa = join(dir, randomBytes(8).toString("hex"));
  mkdirSync(casa, { mode: 0o700 });
  possiedi(casa, uid);
  return { uid, casa };
}
const PORTA = Number(process.env.ASCOLTO || 7070);
// The shared secret: from the environment, or made here once in the volume
// EasyFlow reads it from (AGENTE_SEGRETO_FILE), so nobody has to type it.
function segreto() {
  if (process.env.AGENTE_SEGRETO) return process.env.AGENTE_SEGRETO;
  const file = process.env.AGENTE_SEGRETO_FILE;
  if (!file) return "";
  if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString("hex") + "\n", { mode: 0o644 });
  return readFileSync(file, "utf8").trim();
}
const SEGRETO = Buffer.from(segreto());
delete process.env.AGENTE_SEGRETO;
const MAX_TURNI = Number(process.env.MAX_TURNI || 4);
const DURATA_MS = 20 * 60 * 1000;
const ID = /^[A-Za-z0-9_-]{1,80}$/;

// EasyFlow sends the assistant's instructions (web/src/lib/ai/agent.ts
// `systemPrompt`) with each turn; these lines come after them.
const REGOLE = [
  "Lavori sul server di EasyFlow per una sola persona: i dati di EasyFlow (lavori, giornata, ticket, calendario, email, To Do) li hai solo con gli strumenti di easyflow.",
  "Le modifiche passano dagli strumenti di easyflow, che chiedono conferma alla persona quando serve: non cercare altre strade.",
].join(" ");
const sistema = (r) => `${String(r.sistema || "").slice(0, 60000)}\n\n${REGOLE}`;

const ACCOUNT = "L'account di Claude Code non è valido o è scaduto: rifai «claude setup-token» sul tuo PC e incolla il codice nuovo in EasyFlow (Impostazioni → Assistente).";

const ACCOUNT_AGY = "L'accesso ad Antigravity non vale più: ricollegalo da EasyFlow (Impostazioni → Assistente).";

let attivi = 0;

function log(...a) {
  console.log(new Date().toISOString(), ...a);
}

function uguale(a) {
  const b = Buffer.from(String(a || ""));
  return SEGRETO.length > 0 && b.length === SEGRETO.length && timingSafeEqual(b, SEGRETO);
}

function breve(s, n = 140) {
  s = String(s ?? "").replace(/\s+/g, " ").trim();
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

/// One line for a tool the engine used: its name and the meaningful argument.
function passo(nome, input) {
  const n = String(nome || "").replace(/^mcp__easyflow__/, "");
  const i = input || {};
  const det = i.file_path || i.path || i.pattern || i.url || i.query || i.testo || i.percorso || i.voce || i.description || "";
  return { nome: n, dettaglio: breve(det) };
}

// ---------- model and effort ----------

const IMPEGNI = new Set(["low", "medium", "high", "xhigh", "max"]);
const impegno = (r) => (IMPEGNI.has(r.impegno) ? r.impegno : "");

/// Claude Code: EasyFlow's tools (their confirmations are EasyFlow's) and the
/// web; nothing else (no commands, no file edits).
const CONSENTITI = ["mcp__easyflow", "WebSearch", "WebFetch", "TodoWrite"];
const NEGATI = ["Bash", "Edit", "Write", "MultiEdit", "NotebookEdit", "Task"];

/// `agy models` with the person's account: the model names, one per line.
function modelliAgy(r, finisci) {
  const { uid, casa, tmp } = posto(r.persona);
  const chi = `agy:${r.persona}`;
  if (occupati.has(chi)) return finisci({ tipo: "fine", modelli: [], errore: "Antigravity sta lavorando: riprova tra poco." });
  occupati.add(chi);
  metti(casa, r.file, uid);
  const p = spawn("agy", ["models"], { cwd: casa, env: { PATH: process.env.PATH, HOME: casa, TMPDIR: tmp, LANG: "C.UTF-8" }, stdio: ["ignore", "pipe", "pipe"], ...come(uid) });
  let testo = "";
  p.stdout.on("data", (b) => { testo += b.toString("utf8"); });
  const tempo = setTimeout(() => p.kill("SIGTERM"), 30000);
  p.on("close", () => {
    clearTimeout(tempo);
    occupati.delete(chi);
    const file = riprendi(casa, Object.keys(r.file || {}));
    const modelli = [...new Set(pulito(testo).split("\n").map((l) => l.trim().replace(/^[*\-•> ]+/, "").split(/\s+/)[0]).filter((w) => w && w.length >= 3 && w.includes("-") && /^[a-z0-9._\/:-]+$/.test(w)))];
    finisci({ tipo: "fine", modelli, ...(file ? { file } : {}) });
  });
}

// Foto allegate nella chat (già ridotte dall'app): al massimo 8, solo questi formati.
const TIPI_IMMAGINE = { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp" };
function immagini(r) {
  if (!Array.isArray(r.immagini)) return [];
  return r.immagini
    .filter((i) => i && TIPI_IMMAGINE[i.tipo] && typeof i.dati === "string" && /^[A-Za-z0-9+/=]+$/.test(i.dati))
    .slice(0, 8);
}

/// agy non accetta immagini nel messaggio (solo testo): le foto diventano file nella cartella della conversazione e la
/// domanda dice dove sono; le legge da solo. I file più vecchi di un giorno si tolgono.
function conFileImmagini(r, cartella, uid) {
  const foto = immagini(r);
  if (!foto.length) return r.testo;
  const dir = join(cartella, "allegati");
  if (!existsSync(dir)) {
    mkdirSync(dir, { mode: 0o700 });
    possiedi(dir, uid);
  }
  for (const n of readdirSync(dir)) {
    try {
      if (Date.now() - statSync(join(dir, n)).mtimeMs > 86_400_000) rmSync(join(dir, n), { force: true });
    } catch {}
  }
  const t = Date.now().toString(36);
  let testa = "";
  foto.forEach((f, n) => {
    const file = join(dir, `${t}-${n + 1}.${TIPI_IMMAGINE[f.tipo]}`);
    writeFileSync(file, Buffer.from(f.dati, "base64"), { mode: 0o600 });
    possiedi(file, uid);
    testa += `Immagine allegata: ${file}\n`;
  });
  return `${testa}Guarda le immagini allegate prima di rispondere.\n\n${r.testo}`;
}

/// What a turn of Claude Code used, from its events: the steps (one request each, every one reads the whole
/// conversation again), the tokens read and written, the context after the last step and the model's window;
/// and the plan's limits (`rate_limit_event`, sent at each turn).
function contatore() {
  const u = { passi: 0, letti: 0, scritti: 0, contesto: 0, finestra: 0 };
  let modello = "", corrente = null, limiti = null;
  return {
    evento(e) {
      if (e.type === "system" && e.subtype === "init" && typeof e.model === "string") modello = e.model;
      else if (e.type === "rate_limit_event" && e.rate_limit_info) limiti = e.rate_limit_info;
      else if (e.type === "stream_event" && !e.parent_tool_use_id) {
        const ev = e.event || {};
        if (ev.type === "message_start") {
          const x = ev.message?.usage || {};
          const dentro = (x.input_tokens || 0) + (x.cache_read_input_tokens || 0) + (x.cache_creation_input_tokens || 0);
          u.passi += 1;
          u.letti += dentro;
          corrente = { dentro, fuori: x.output_tokens || 0 };
          u.scritti += corrente.fuori;
        } else if (ev.type === "message_delta" && corrente && typeof ev.usage?.output_tokens === "number") {
          u.scritti += ev.usage.output_tokens - corrente.fuori;
          corrente.fuori = ev.usage.output_tokens;
        }
        if (corrente) u.contesto = corrente.dentro + corrente.fuori;
      } else if (e.type === "result" && e.modelUsage && typeof e.modelUsage === "object") {
        const m = e.modelUsage[modello] || Object.values(e.modelUsage).sort((a, b) => (b.contextWindow || 0) - (a.contextWindow || 0))[0];
        if (m && m.contextWindow > 0) u.finestra = m.contextWindow;
      }
    },
    fine: () => ({ uso: u.passi ? u : null, limiti }),
  };
}

function turnoClaude(r, manda, fine) {
  const { uid, casa, tmp, cartella } = posto(r.persona, r.conversazione);
  const mcp = {
    mcpServers: {
      easyflow: { type: "http", url: r.mcp.url, headers: { Authorization: `Bearer ${r.mcp.gettone}` } },
    },
  };
  const args = [
    "-p",
    "--output-format", "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--permission-mode", "dontAsk",
    "--allowedTools", CONSENTITI.join(","),
    "--disallowedTools", NEGATI.join(","),
    "--mcp-config", JSON.stringify(mcp),
    "--strict-mcp-config",
    // Niente impostazioni personali (hook, plugin): solo quello che passa EasyFlow.
    "--setting-sources", "project",
    "--append-system-prompt", sistema(r),
  ];
  if (r.sessione && ID.test(r.sessione.replace(/-/g, ""))) args.push("--resume", r.sessione);
  if (r.modello && /^[A-Za-z0-9._-]{1,60}$/.test(r.modello)) args.push("--model", r.modello);
  if (impegno(r)) args.push("--effort", impegno(r));
  const env = {
    PATH: process.env.PATH,
    HOME: casa,
    TMPDIR: tmp,
    LANG: "C.UTF-8",
    DISABLE_AUTOUPDATER: "1",
    DISABLE_TELEMETRY: "1",
    DISABLE_ERROR_REPORTING: "1",
    CLAUDE_CODE_OAUTH_TOKEN: r.token,
    MCP_TOOL_TIMEOUT: "480000",
  };
  // Con le foto il messaggio va come JSON con le immagini dentro (provato con Claude Code l'11/12/2026).
  const foto = immagini(r);
  if (foto.length) args.push("--input-format", "stream-json");
  const p = spawn("claude", args, { cwd: cartella, env, stdio: ["pipe", "pipe", "pipe"], ...come(uid) });
  p.stdin.end(
    foto.length
      ? JSON.stringify({
          type: "user",
          message: {
            role: "user",
            content: [
              ...foto.map((f) => ({ type: "image", source: { type: "base64", media_type: f.tipo, data: f.dati } })),
              { type: "text", text: r.testo },
            ],
          },
        }) + "\n"
      : r.testo,
  );
  let resto = "";
  let errori = "";
  let testo = "";
  let finito = false;
  let sessione = r.sessione || null;
  let negato = false;
  const conta = contatore();
  const chiudi = (esito) => {
    if (finito) return;
    finito = true;
    fine({ tipo: "fine", testo, sessione, ...conta.fine(), ...esito });
  };
  p.stdout.on("data", (b) => {
    resto += b.toString("utf8");
    let i;
    while ((i = resto.indexOf("\n")) >= 0) {
      const riga = resto.slice(0, i).trim();
      resto = resto.slice(i + 1);
      if (!riga) continue;
      let e;
      try {
        e = JSON.parse(riga);
      } catch {
        continue;
      }
      if (e.session_id && e.session_id !== sessione) {
        sessione = e.session_id;
        manda({ tipo: "sessione", id: sessione });
      }
      conta.evento(e);
      if (e.type === "system" && e.subtype === "api_retry" && (e.error_status === 401 || e.error === "authentication_failed")) {
        negato = true;
      } else if (e.type === "stream_event") {
        const ev = e.event || {};
        if (ev.type === "message_start" && testo && !testo.endsWith("\n\n")) {
          testo += "\n\n";
          manda({ tipo: "testo", testo: "\n\n" });
        } else if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta" && ev.delta.text) {
          testo += ev.delta.text;
          manda({ tipo: "testo", testo: ev.delta.text });
        }
      } else if (e.type === "assistant") {
        for (const c of e.message?.content || []) {
          if (c.type === "tool_use") manda({ tipo: "passo", ...passo(c.name, c.input) });
        }
      } else if (e.type === "result") {
        const errore = e.is_error || negato || /authenticat|401/i.test(String(e.result || "")) && !testo.trim();
        if (!testo.trim() && e.result && !errore) testo = String(e.result);
        chiudi({
          errore: !errore ? null : negato || /authenticat|401|oauth/i.test(String(e.result || "")) ? ACCOUNT : breve(e.result || e.subtype || "errore", 400),
          account: errore && (negato || /authenticat|401|oauth/i.test(String(e.result || ""))),
          costo: typeof e.total_cost_usd === "number" ? e.total_cost_usd : null,
        });
      }
    }
  });
  p.stderr.on("data", (b) => {
    errori = (errori + b.toString("utf8")).slice(-4000);
  });
  p.on("error", (err) => chiudi({ errore: `Il motore non parte: ${err.message}` }));
  p.on("close", (code) => {
    if (finito) return;
    const t = errori.toLowerCase();
    const account = /oauth|token|unauthor|401|invalid api key|login/.test(t);
    chiudi({
      errore: account
        ? ACCOUNT
        : `Il motore si è fermato (codice ${code}). ${breve(errori, 300)}`,
      account,
    });
  });
  return () => {
    if (!finito && p.exitCode === null) p.kill("SIGTERM");
    setTimeout(() => {
      if (p.exitCode === null) p.kill("SIGKILL");
    }, 3000).unref();
  };
}

/// The account's files (agy's sign-in, sealed in EasyFlow)
/// written in the person's home for the turn, read back (the engine may
/// refresh them) and deleted after it. One turn at a time per person and
/// engine that uses files.
const occupati = new Set();
const NOME_SICURO = /^(?!\/)(?!.*\.\.)[A-Za-z0-9._\/-]{1,200}$/;

function metti(casa, file, uid) {
  for (const [nome, testo] of Object.entries(file || {})) {
    if (!NOME_SICURO.test(nome)) continue;
    const p = join(casa, nome);
    let d = casa;
    for (const parte of nome.split("/").slice(0, -1)) {
      d = join(d, parte);
      if (!existsSync(d)) {
        mkdirSync(d, { mode: 0o700 });
        possiedi(d, uid);
      }
    }
    writeFileSync(p, String(testo), { mode: 0o600 });
    possiedi(p, uid);
  }
}

function riprendi(casa, nomi) {
  const file = {};
  for (const nome of nomi) {
    if (!NOME_SICURO.test(nome)) continue;
    const p = join(casa, nome);
    try {
      if (existsSync(p)) file[nome] = readFileSync(p, "utf8");
    } catch {}
    rmSync(p, { force: true });
  }
  return Object.keys(file).length ? file : null;
}

/// Every small file a login left in its home (agy keeps its sign-in in files
/// of its own): at most 1 MB in all, logs and caches left out.
function raccogli(casa) {
  const file = {};
  let tot = 0;
  const giro = (dir, rel) => {
    for (const n of readdirSync(dir)) {
      const p = join(dir, n), r = rel ? `${rel}/${n}` : n;
      let st;
      try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) {
        if (!/^(log|logs|cache|\.cache|tmp|brain|conversations)$/i.test(n)) giro(p, r);
      } else if (st.isFile() && st.size <= 256 * 1024 && tot + st.size <= 1024 * 1024 && NOME_SICURO.test(r)) {
        tot += st.size;
        file[r] = readFileSync(p, "utf8");
      }
    }
  };
  giro(casa, "");
  return Object.keys(file).length ? file : null;
}

const pulito = (s) => String(s).replace(/\x1b\[[0-9;]*m/g, "");

// ---------- Antigravity (agy) ----------

/// `agy login --no-browser`: the Google link at once; the person signs in and
/// pastes the code in the panel, which comes here as a later line.
function accessoAgy(persona, manda, finisci) {
  const { uid, casa } = casaAccesso(persona);
  const p = spawn("agy", ["login", "--no-browser"], { cwd: casa, env: { PATH: process.env.PATH, HOME: casa, TMPDIR: casa, LANG: "C.UTF-8" }, stdio: ["pipe", "pipe", "pipe"], ...come(uid) });
  let testo = "", detto = false;
  const leggi = (b) => {
    testo += pulito(b.toString("utf8"));
    if (detto) return;
    const url = testo.match(/https:\/\/accounts\.google\.com\S+/)?.[0];
    if (url) {
      detto = true;
      manda({ tipo: "accesso", url, incolla: true });
    }
  };
  p.stdout.on("data", leggi);
  p.stderr.on("data", leggi);
  const tempo = setTimeout(() => p.kill("SIGTERM"), 16 * 60 * 1000);
  p.on("close", (code) => {
    clearTimeout(tempo);
    const file = code === 0 ? raccogli(casa) : null;
    rmSync(casa, { recursive: true, force: true });
    finisci(file ? { tipo: "fine", file } : { tipo: "fine", errore: detto ? `Accesso non completato. ${breve(testo.split("\n").slice(-3).join(" "), 200)}` : `agy non ha dato il collegamento. ${breve(testo, 200)}` });
  });
  return {
    ferma: () => p.exitCode === null && p.kill("SIGTERM"),
    codice: (c) => {
      if (p.exitCode === null && typeof c === "string" && c.length < 4000) p.stdin.write(c.trim() + "\n");
    },
  };
}

function turnoAgy(r, manda, fine) {
  const { uid, casa, tmp, cartella } = posto(r.persona, r.conversazione);
  const chi = `agy:${r.persona}`;
  if (occupati.has(chi)) {
    fine({ tipo: "fine", errore: "Antigravity sta già lavorando per te in un'altra conversazione: riprova tra poco." });
    return () => {};
  }
  occupati.add(chi);
  metti(casa, r.file, uid);
  const env = { PATH: process.env.PATH, HOME: casa, TMPDIR: tmp, LANG: "C.UTF-8" };
  let p = null, finito = false;
  const chiudi = (esito, testo, sessione) => {
    if (finito) return;
    finito = true;
    occupati.delete(chi);
    const file = riprendi(casa, Object.keys(r.file || {}));
    fine({ tipo: "fine", testo, sessione, ...(file ? { file } : {}), ...esito });
  };
  // The memory for this turn: its MCP server with the turn's token.
  const mcp = spawn("agy", ["mcp", "add", "--header", `Authorization: Bearer ${r.mcp.gettone}`, "easyflow", r.mcp.url], { cwd: casa, env, stdio: "ignore", ...come(uid) });
  mcp.on("error", () => {});
  // As EasyIsland (antigravity.rs `effort_flag`): no `--effort` when the
  // model's name already has one (`gemini-…-high`): agy refuses both.
  const inNome = IMPEGNI.has(String(r.modello || "").trim().split("-").pop());
  let testoAgy = r.testo;
  try {
    testoAgy = conFileImmagini(r, cartella, uid);
  } catch (e) {
    log(`foto per agy non salvate: ${e.message}`);
  }
  const lancia = (conImpegno) => {
    if (finito) return;
    const args = ["--output-format", "stream-json", "--settings", JSON.stringify({ permissions: { allow: ["mcp(easyflow/*)"] } })];
    if (r.sessione && /^[A-Za-z0-9_-]{6,80}$/.test(r.sessione)) args.push("--conversation", r.sessione);
    if (r.modello && /^[A-Za-z0-9._-]{1,60}$/.test(r.modello)) args.push("--model", r.modello);
    if (conImpegno) args.push("--effort", impegno(r));
    // The instructions at the start of a conversation (agy has no system prompt option).
    args.push(`--print=${r.sessione ? "" : sistema(r) + "\n\n---\n\n"}${testoAgy}`);
    p = spawn("agy", args, { cwd: cartella, env, stdio: ["ignore", "pipe", "pipe"], ...come(uid) });
    let resto = "", errori = "", testo = "", sessione = r.sessione || null, risposta = "", stato = "";
    p.stdout.on("data", (b) => {
      resto += b.toString("utf8");
      let i;
      while ((i = resto.indexOf("\n")) >= 0) {
        const riga = resto.slice(0, i).trim();
        resto = resto.slice(i + 1);
        let e;
        try { e = JSON.parse(riga); } catch { continue; }
        const ev = e.event || e.type;
        const v = (ev && e[ev] && typeof e[ev] === "object") ? e[ev] : e;
        const id = v.conversation_id || e.conversation_id;
        if (id && id !== sessione) {
          sessione = id;
          manda({ tipo: "sessione", id });
        }
        if (ev === "step_update") {
          if (v.step_type === "agent_response" && v.text_delta) {
            testo += v.text_delta;
            manda({ tipo: "testo", testo: v.text_delta });
          } else if (v.step_type === "tool" && (v.state === "DONE" || v.state === "ERROR")) {
            const info = v.tool_info || {};
            const par = info.parameters || {};
            manda({ tipo: "passo", nome: String(info.name || v.tool_name || "strumento").replace(/^easyflow[/_]+/, ""), dettaglio: breve(Object.values(par)[0] ?? "") });
          }
        } else if (ev === "result") {
          risposta = String(v.response || "");
          stato = String(v.status || "");
        }
      }
    });
    p.stderr.on("data", (b) => { errori = (errori + b.toString("utf8")).slice(-4000); });
    p.on("error", (err) => chiudi({ errore: `Antigravity non parte: ${err.message}` }, testo, sessione));
    p.on("close", (code) => {
      if (!testo.trim() && risposta) testo = risposta;
      const t = errori.toLowerCase();
      // agy refuses some model + effort pairs before starting: once more
      // without `--effort`, the model's own (as EasyIsland).
      const rifiuto = !testo.trim() && (t.includes("invalid model selection") || t.includes("conflicts with --effort"));
      if (rifiuto && conImpegno) return lancia(false);
      if (rifiuto) return chiudi({ errore: `Antigravity non accetta il modello «${r.modello || "predefinito"}»: scegline un altro.` }, testo, sessione);
      const account = !testo.trim() && /sign in|login|log in|auth|credential/.test(t);
      const errore = account ? ACCOUNT_AGY : (code !== 0 || (stato && stato !== "SUCCESS")) && !testo.trim() ? `Antigravity si è fermato (${stato || "codice " + code}). ${breve(errori, 300)}` : null;
      chiudi({ errore, account }, testo, sessione);
    });
  };
  mcp.on("close", () => lancia(!!impegno(r) && !inNome));
  return () => {
    if (p && !finito && p.exitCode === null) p.kill("SIGTERM");
  };
}

const server = net.createServer((sock) => {
  sock.setNoDelay(true);
  let buf = "";
  let iniziato = false;
  let ferma = null;
  const manda = (o) => {
    if (!sock.destroyed) sock.write(JSON.stringify(o) + "\n");
  };
  const tempo = setTimeout(() => {
    if (ferma) ferma();
    manda({ tipo: "fine", errore: "Il turno è durato troppo (20 minuti) ed è stato fermato." });
    sock.end();
  }, DURATA_MS);
  const finisci = (o) => {
    clearTimeout(tempo);
    manda(o);
    sock.end();
  };
  let dopo = null;
  let coda = "";
  sock.on("data", (b) => {
    if (iniziato) {
      // Later lines: only the pasted code of a login in progress.
      if (!dopo) return;
      coda += b.toString("utf8");
      if (coda.length > 8000) return sock.destroy();
      let k;
      while ((k = coda.indexOf("\n")) >= 0) {
        try { dopo(JSON.parse(coda.slice(0, k)).codice); } catch {}
        coda = coda.slice(k + 1);
      }
      return;
    }
    buf += b.toString("utf8");
    // Con le foto allegate la richiesta è più grande (8 foto ridotte stanno sotto i 16 MB).
    if (buf.length > 16_000_000) return sock.destroy();
    const i = buf.indexOf("\n");
    if (i < 0) return;
    iniziato = true;
    let r;
    try {
      r = JSON.parse(buf.slice(0, i));
    } catch {
      return sock.destroy();
    }
    if (!uguale(r.segreto)) {
      log("richiesta rifiutata: segreto sbagliato");
      return sock.destroy();
    }
    if (r.tipo === "modelli") {
      if (!ID.test(r.persona || "") || r.motore !== "antigravity") return finisci({ tipo: "fine", modelli: [] });
      modelliAgy(r, finisci);
      return;
    }
    if (r.tipo === "accesso") {
      const chiLogin = ID.test(r.persona || "") ? r.persona : "";
      if (r.motore === "antigravity") {
        const a = accessoAgy(chiLogin, manda, finisci);
        ferma = a.ferma;
        dopo = a.codice;
      } else return finisci({ tipo: "fine", errore: "Questo motore si collega con il codice di setup-token." });
      return;
    }
    if (!ID.test(r.persona || "") || !ID.test(r.conversazione || "") || typeof r.testo !== "string" || !(r.token || r.file) || !r.mcp?.url) {
      return finisci({ tipo: "fine", errore: "Richiesta non valida." });
    }
    if (!["claude", "antigravity"].includes(r.motore)) {
      return finisci({ tipo: "fine", errore: "Motore non ancora disponibile sul server." });
    }
    if (attivi >= MAX_TURNI) {
      return finisci({ tipo: "fine", errore: "Il server sta già lavorando per altri: riprova tra poco." });
    }
    attivi++;
    log(`turno ${r.persona}/${r.conversazione} (${r.motore})`);
    let contato = true;
    const rilascia = () => {
      if (contato) {
        contato = false;
        attivi--;
      }
    };
    ferma = (r.motore === "antigravity" ? turnoAgy : turnoClaude)(r, manda, (o) => {
      rilascia();
      log(`fine ${r.persona}/${r.conversazione}${o.errore ? " con errore" : ""}`);
      finisci(o);
    });
    r.token = "";
    r.file = null;
  });
  sock.on("close", () => {
    clearTimeout(tempo);
    if (ferma) ferma();
  });
  sock.on("error", () => {});
});

if (!SEGRETO.length) {
  console.error("Segreto mancante (AGENTE_SEGRETO o AGENTE_SEGRETO_FILE): il servizio non parte.");
  process.exit(1);
}
server.listen(PORTA, "0.0.0.0", () => log(`agente in ascolto sulla ${PORTA}`));
