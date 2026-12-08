// Avvisi personali: cosa è successo ai propri lavori per mano di altri (assegnazioni, commenti, cambi di stato) e il
// promemoria del giorno con le scadenze. Si leggono dal campanello in alto; se lo si consente, arrivano anche come
// notifiche del sistema (Windows, telefono) mentre EasyFlow è aperto, anche in un'altra finestra o ridotto a icona.
//
// Tutto è calcolato dalla copia locale (cronologia e lavori), quindi non serve altro dal server: le novità arrivano
// con la sincronizzazione. Cosa è già stato letto lo ricorda ogni dispositivo per conto suo.

import { useSyncExternalStore } from "react";
import type { Activity, User, WorkItem } from "./api";
import { isDesktop } from "./config";
import { api } from "./api";
import { STATUS_LABEL, involves, itemCode } from "./labels";
import { addDays } from "./dates";
import { isOverdue } from "./workload";

export interface Notice {
  /** `a<id attività>` oppure `due<giorno>`. */
  key: string;
  /** Id dell'attività (0 per il promemoria delle scadenze): serve per sapere cosa è nuovo. */
  activityId: number;
  at: string;
  kind: "assigned" | "created" | "comment" | "mention" | "status" | "due";
  actorId: number | null;
  itemId: number | null;
  title: string;
  text: string;
  to: string;
}

const name = (users: User[], id: number | null) => users.find((u) => u.id === id)?.name.split(" ")[0] ?? "Qualcuno";

/**
 * Avvisi per `me`, dal più recente. Contano solo le azioni degli altri:
 * - assegnazione a me (o lavoro creato già assegnato a me);
 * - commento su un lavoro in cui sono coinvolto o che ho creato;
 * - menzione («@Nome») in un commento, su qualsiasi lavoro (al posto dell'avviso del commento);
 * - cambio di stato di un lavoro di cui sono responsabile o che ho creato;
 * - una volta al giorno, i miei lavori aperti scaduti o in scadenza oggi.
 */
export function noticesFor(activity: Activity[], items: WorkItem[], users: User[], me: number, today: string): Notice[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  const out: Notice[] = [];
  // Commento in cui sono menzionato: basta l'avviso della menzione.
  const commentKey = (a: Activity) => `${a.work_item_id}|${a.actor_id}|${a.created_at.slice(0, 16)}`;
  const mentionedMe = new Set(activity.filter((a) => a.action === "mentioned" && a.detail === String(me)).map(commentKey));
  for (const a of activity) {
    if (a.actor_id === me || a.actor_id === null || a.id <= 0 || a.work_item_id === null) continue;
    const w = byId.get(a.work_item_id);
    if (!w) continue;
    const who = name(users, a.actor_id);
    const base = { key: `a${a.id}`, activityId: a.id, at: a.created_at, actorId: a.actor_id, itemId: w.id, to: `/lavori/${w.id}` };
    const title = `${itemCode(w.id)} · ${w.title}`;
    if (a.action === "assigned" && a.detail === String(me))
      out.push({ ...base, kind: "assigned", title, text: `${who} ti ha assegnato questo lavoro` });
    else if (a.action === "created" && w.owner_id === me)
      out.push({ ...base, kind: "created", title, text: `${who} ha creato questo lavoro per te` });
    else if (a.action === "mentioned" && a.detail === String(me))
      out.push({ ...base, kind: "mention", title, text: `${who} ti ha menzionato in un commento` });
    else if (a.action === "commented" && (involves(w, me) || w.created_by === me) && !mentionedMe.has(commentKey(a)))
      out.push({ ...base, kind: "comment", title, text: `${who} ha scritto un commento` });
    else if (a.action === "status" && (w.owner_id === me || w.created_by === me) && a.detail in STATUS_LABEL)
      out.push({
        ...base,
        kind: "status",
        title,
        text: `${who} l'ha segnato come «${STATUS_LABEL[a.detail as keyof typeof STATUS_LABEL].toLowerCase()}»`,
      });
  }
  out.sort((x, y) => y.at.localeCompare(x.at) || y.activityId - x.activityId);

  const mine = items.filter((i) => i.status !== "done" && i.status !== "cancelled" && involves(i, me));
  const late = mine.filter((i) => isOverdue(i, today)).length;
  const dueToday = mine.filter((i) => i.due_date === today && !isOverdue(i, today)).length;
  if (late + dueToday > 0) {
    const lavori = (n: number) => `${n} ${n === 1 ? "lavoro" : "lavori"}`;
    const text = !late
      ? `Hai ${lavori(dueToday)} in scadenza oggi`
      : !dueToday
        ? `Hai ${lavori(late)} ${late === 1 ? "scaduto" : "scaduti"}`
        : `Hai ${lavori(dueToday)} in scadenza oggi e ${late} ${late === 1 ? "scaduto" : "scaduti"}`;
    out.unshift({
      key: `due${today}`,
      activityId: 0,
      at: `${today}T00:00:00Z`,
      kind: "due",
      actorId: null,
      itemId: null,
      title: "Le tue scadenze",
      text,
      to: `/lavori?responsabile=${me}&raggruppa=scadenza`,
    });
  }
  return out.slice(0, 40);
}

// ------------------------------------------------------------------ cosa è già stato visto (per dispositivo)

interface Seen {
  /** Avvisi letti (chiavi). */
  read: string[];
  /** Attività fino a cui sono già partite le notifiche del sistema. */
  notifiedUpTo: number;
  /** Giorno dell'ultimo promemoria delle scadenze mandato al sistema. */
  dueNotified: string;
  /** Notifiche del sistema accese su questo dispositivo. */
  system: boolean;
  /** Iscritto alle notifiche push del server: arrivano anche ad app chiusa, e l'app non le ripete. */
  push?: boolean;
}

const KEY = (me: number) => `ef_notices_${me}`;
const listeners = new Set<() => void>();
const cache = new Map<number, Seen>();

function load(me: number): Seen {
  const c = cache.get(me);
  if (c) return c;
  let s: Seen = { read: [], notifiedUpTo: -1, dueNotified: "", system: false };
  try {
    s = { ...s, ...JSON.parse(localStorage.getItem(KEY(me)) ?? "{}") };
  } catch {
    /* archiviazione non disponibile */
  }
  cache.set(me, s);
  return s;
}

function save(me: number, s: Seen) {
  cache.set(me, s);
  try {
    localStorage.setItem(KEY(me), JSON.stringify(s));
  } catch {
    /* archiviazione non disponibile */
  }
  listeners.forEach((l) => l());
}

export function useSeen(me: number): Seen {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => load(me),
  );
}

export function markRead(me: number, keys: string[]) {
  const s = load(me);
  const read = [...new Set([...keys, ...s.read])].slice(0, 300);
  save(me, { ...s, read });
}

/**
 * Prima apertura su questo dispositivo: quanto c'è già in cronologia conta come visto (niente valanga di avvisi
 * vecchi); il promemoria delle scadenze di oggi resta da leggere.
 */
export function initSeen(me: number, notices: Notice[]) {
  const s = load(me);
  if (s.notifiedUpTo >= 0) return;
  const max = Math.max(0, ...notices.map((n) => n.activityId));
  save(me, { ...s, notifiedUpTo: max, read: notices.filter((n) => n.kind !== "due").map((n) => n.key) });
}

// ------------------------------------------------------------------ notifiche del sistema

export type Permission = "granted" | "denied" | "default" | "unsupported";

export async function systemPermission(): Promise<Permission> {
  if (isDesktop) {
    try {
      const { isPermissionGranted } = await import("@tauri-apps/plugin-notification");
      return (await isPermissionGranted()) ? "granted" : "default";
    } catch {
      return "unsupported";
    }
  }
  return typeof Notification === "undefined" ? "unsupported" : Notification.permission;
}

// ------------------------------------------------------------------ notifiche push (browser e telefono)

/** Il browser sa ricevere notifiche push (l'app desktop no: lì le manda l'app stessa). */
export const pushSupported = () =>
  !isDesktop &&
  typeof navigator !== "undefined" &&
  "serviceWorker" in navigator &&
  typeof window !== "undefined" &&
  "PushManager" in window;

function keyBytes(b64: string) {
  const s = atob(b64.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

/** Iscrive questo browser alle notifiche push del server (o rinnova l'iscrizione). */
export async function pushSubscribe(): Promise<boolean> {
  if (!pushSupported()) return false;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) return false;
    const { key } = await api.get<{ key: string }>("/push/key");
    let sub = await reg.pushManager.getSubscription();
    try {
      sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
    } catch {
      // Iscrizione fatta con un'altra chiave (altro server): si rifà.
      await sub?.unsubscribe();
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
    }
    await api.post("/push/subscriptions", sub.toJSON());
    return true;
  } catch {
    return false;
  }
}

/** Toglie l'iscrizione di questo browser (spegnendo le notifiche o uscendo). */
export async function pushUnsubscribe(me: number) {
  if (load(me).push) save(me, { ...load(me), push: false });
  if (!pushSupported()) return;
  try {
    const sub = await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription();
    if (!sub) return;
    await api.post("/push/unsubscribe", { endpoint: sub.endpoint }).catch(() => undefined);
    await sub.unsubscribe();
  } catch {
    /* già tolta */
  }
}

/** All'apertura: se le push erano accese, l'iscrizione viene ricontrollata (il browser a volte la rinnova). */
export async function refreshPush(me: number) {
  const s = load(me);
  if (!s.system || !s.push || typeof Notification === "undefined" || Notification.permission !== "granted") return;
  if (!(await pushSubscribe())) save(me, { ...load(me), push: false });
}

/** Accende o spegne le notifiche del sistema su questo dispositivo (accendendo, chiede il permesso). */
export async function setSystemNotices(me: number, on: boolean): Promise<Permission> {
  let perm = await systemPermission();
  if (on && perm === "default") {
    if (isDesktop) {
      const { requestPermission } = await import("@tauri-apps/plugin-notification");
      perm = (await requestPermission()) === "granted" ? "granted" : "denied";
    } else if (typeof Notification !== "undefined") {
      perm = await Notification.requestPermission();
    }
  }
  const system = on && perm === "granted";
  if (!system) await pushUnsubscribe(me);
  const push = system && (await pushSubscribe());
  save(me, { ...load(me), system, push });
  return perm;
}

async function show(n: Notice, open: (to: string) => void) {
  const body = n.kind === "due" ? n.text : `${n.text}\n${n.title}`;
  const title = n.kind === "due" ? "EasyFlow · scadenze" : "EasyFlow";
  if (isDesktop) {
    const { sendNotification } = await import("@tauri-apps/plugin-notification");
    sendNotification({ title, body });
    return;
  }
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  // Sui telefoni le notifiche passano dal service worker (il clic riapre la pagina giusta).
  const reg = "serviceWorker" in navigator ? await navigator.serviceWorker.getRegistration() : undefined;
  if (reg) {
    await reg.showNotification(title, { body, tag: n.key, icon: "/icons/icon-192.png", data: { url: n.to } });
    return;
  }
  const note = new Notification(title, { body, tag: n.key, icon: "/icons/icon-192.png" });
  note.onclick = () => {
    window.focus();
    open(n.to);
    note.close();
  };
}

/** Manda al sistema gli avvisi nuovi (al massimo 3 per volta, poi un riassunto) e il promemoria del giorno. */
export function notifySystem(me: number, notices: Notice[], today: string, open: (to: string) => void) {
  const s = load(me);
  if (s.notifiedUpTo < 0) return;
  const fresh = notices.filter((n) => n.activityId > s.notifiedUpTo).sort((a, b) => a.activityId - b.activityId);
  const due = notices.find((n) => n.kind === "due" && s.dueNotified !== today);
  if (!fresh.length && !due) return;
  save(me, {
    ...s,
    notifiedUpTo: Math.max(s.notifiedUpTo, ...fresh.map((n) => n.activityId)),
    dueNotified: due ? today : s.dueNotified,
  });
  // Con le push le notifiche arrivano dal server (anche ad app chiusa): l'app non le ripete.
  if (!s.system || s.push) return;
  // Solo novità recenti: dopo giorni offline non si riversa tutto sul sistema (resta nel campanello).
  const recent = fresh.filter((n) => n.at >= addDays(today, -1));
  const list = recent.length > 3 ? recent.slice(-2) : recent;
  for (const n of list) void show(n, open).catch(() => undefined);
  if (recent.length > 3)
    void show(
      { ...recent[0], key: "riassunto", kind: "due", title: "", text: `Altre ${recent.length - 2} novità nel campanello`, to: "/" },
      open,
    ).catch(() => undefined);
  if (due) void show(due, open).catch(() => undefined);
}
