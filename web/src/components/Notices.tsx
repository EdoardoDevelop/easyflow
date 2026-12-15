// Campanello degli avvisi nella barra in alto: quanti avvisi non letti ci sono, l'elenco e l'interruttore delle
// notifiche del sistema. Monta anche il controllo che manda le novità al sistema a ogni sincronizzazione.

import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { AtSign, Bell, BellOff, BellRing, CalendarClock, CircleDot, MessageSquare, UserPlus } from "lucide-react";
import { useActivity, useItems, useLookups, useMe } from "../lib/hooks";
import { todayISO, fmtAgo } from "../lib/dates";
import {
  initSeen,
  markRead,
  noticesFor,
  notifySystem,
  pushSupported,
  refreshPush,
  setSystemNotices,
  systemPermission,
  useSeen,
  type Notice,
  type Permission,
} from "../lib/notify";
import { Avatar, cx } from "./ui";
import { isDesktop } from "../lib/config";
import { toast } from "./toast";

const KIND_ICON = { assigned: UserPlus, created: UserPlus, comment: MessageSquare, mention: AtSign, status: CircleDot, due: CalendarClock };

/** Avvisi di chi usa l'app, calcolati dalla copia locale. */
function useNotices(): Notice[] {
  const me = useMe().data;
  const activity = useActivity({ limit: 200 }).data;
  const items = useItems("all").data;
  const L = useLookups();
  const today = todayISO();
  return useMemo(
    () => (me && activity && items ? noticesFor(activity, items, L.users, me.id, today) : []),
    [me, activity, items, L.users, today],
  );
}

export function NoticeBell() {
  const me = useMe().data!;
  const navigate = useNavigate();
  const notices = useNotices();
  const seen = useSeen(me.id);
  const L = useLookups();
  const [open, setOpen] = useState(false);
  const [perm, setPerm] = useState<Permission>("default");
  const [busy, setBusy] = useState(false);
  const unread = notices.filter((n) => !seen.read.includes(n.key));

  // Prima volta su questo dispositivo: la cronologia passata conta come vista.
  useEffect(() => {
    if (notices.length) initSeen(me.id, notices);
  }, [me.id, notices]);
  // Novità arrivate con la sincronizzazione: anche al sistema, se acceso.
  useEffect(() => {
    if (notices.length) notifySystem(me.id, notices, todayISO(), (to) => navigate(to));
  }, [me.id, notices, navigate]);
  useEffect(() => {
    if (open) void systemPermission().then(setPerm);
  }, [open]);
  useEffect(() => {
    void refreshPush(me.id);
  }, [me.id]);

  const go = (n: Notice) => {
    markRead(me.id, [n.key]);
    setOpen(false);
    navigate(n.to);
  };
  const toggleSystem = async () => {
    setBusy(true);
    const next = await setSystemNotices(me.id, !seen.system).finally(() => setBusy(false));
    setPerm(next);
    if (!seen.system && next === "granted")
      toast(
        pushSupported() ? "Notifiche attive su questo dispositivo, anche con EasyFlow chiuso" : "Notifiche attive su questo dispositivo",
      );
    if (!seen.system && next === "denied")
      toast("Le notifiche sono bloccate: consentile nelle impostazioni del browser o di Windows per questo sito", {
        tone: "error",
        ttl: 8000,
      });
  };

  return (
    <div className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        className="relative rounded-md p-2.5 text-subtle-fg hover:bg-subtle active:bg-subtle md:p-2"
        aria-label={unread.length ? `Avvisi: ${unread.length} da leggere` : "Avvisi"}
        title="Avvisi"
      >
        <Bell size={20} />
        {unread.length > 0 && (
          <span className="absolute top-1 right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#b42318] px-1 text-[11px] leading-none font-semibold text-white tabular-nums">
            {unread.length > 9 ? "9+" : unread.length}
          </span>
        )}
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div className="fixed inset-x-2 top-14 z-40 rounded-lg border border-line bg-surface shadow-lg sm:absolute sm:inset-x-auto sm:top-auto sm:right-0 sm:mt-2 sm:w-96">
            <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-2.5">
              <span className="font-semibold">Avvisi</span>
              {unread.length > 0 && (
                <button
                  className="text-body-sm font-medium text-primary hover:underline"
                  onClick={() =>
                    markRead(
                      me.id,
                      unread.map((n) => n.key),
                    )
                  }
                >
                  Segna tutti come letti
                </button>
              )}
            </div>
            <ul className="max-h-[60vh] divide-y divide-line overflow-y-auto">
              {notices.length === 0 && (
                <li className="px-4 py-8 text-center text-body-md text-muted">
                  <BellRing size={28} className="mx-auto mb-2 text-line-strong" aria-hidden />
                  Niente di nuovo. Qui compaiono i lavori che ti assegnano, i commenti, i cambi di stato fatti da altri e le tue scadenze
                  del giorno.
                </li>
              )}
              {notices.map((n) => {
                const isNew = !seen.read.includes(n.key);
                const Icon = KIND_ICON[n.kind];
                return (
                  <li key={n.key}>
                    <button
                      onClick={() => go(n)}
                      className={cx("flex w-full gap-3 px-4 py-3 text-left hover:bg-subtle", isNew && "bg-primary-container/30")}
                    >
                      <span className="relative mt-0.5 shrink-0">
                        {n.actorId ? (
                          <Avatar user={L.user(n.actorId)} size={28} />
                        ) : (
                          <span className="flex h-7 w-7 items-center justify-center rounded-full bg-warning-bg text-warning-text">
                            <Icon size={15} />
                          </span>
                        )}
                        {n.actorId && (
                          <span className="absolute -right-1 -bottom-1 flex h-4 w-4 items-center justify-center rounded-full border border-surface bg-surface text-muted">
                            <Icon size={10} strokeWidth={2.4} />
                          </span>
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-body-md">{n.text}</span>
                        {n.kind !== "due" && <span className="block truncate text-body-sm text-muted">{n.title}</span>}
                        {n.kind !== "due" && <span className="block text-label-sm text-muted">{fmtAgo(n.at)}</span>}
                      </span>
                      {isNew && <span className="mt-2 h-2 w-2 shrink-0 rounded-full bg-primary" aria-label="Da leggere" />}
                    </button>
                  </li>
                );
              })}
            </ul>
            {perm !== "unsupported" && (
              <div className="flex items-center gap-3 border-t border-line px-4 py-2.5 text-body-sm">
                {seen.system ? <BellRing size={16} className="text-primary" /> : <BellOff size={16} className="text-muted" />}
                <span className="min-w-0 flex-1 text-subtle-fg">
                  Notifiche del sistema su questo dispositivo
                  {busy && <span className="block text-label-sm text-muted">Un momento…</span>}
                  {!busy && seen.system && (
                    <span className="block text-label-sm text-muted">
                      {seen.push
                        ? "Arrivano anche con EasyFlow chiuso."
                        : isDesktop
                          ? "Arrivano anche con la finestra chiusa: EasyFlow resta accanto all'orologio."
                          : "Arrivano mentre EasyFlow è aperto, anche ridotto a icona."}
                    </span>
                  )}
                  {perm === "denied" && <span className="block text-danger">Bloccate: vanno consentite nelle impostazioni.</span>}
                </span>
                <button
                  role="switch"
                  aria-checked={seen.system}
                  aria-label="Notifiche del sistema"
                  disabled={busy}
                  onClick={() => void toggleSystem()}
                  className={cx(
                    "relative h-6 w-10 shrink-0 rounded-full transition-colors disabled:opacity-60",
                    seen.system ? "bg-primary" : "bg-line-strong",
                  )}
                >
                  <span
                    className={cx(
                      "absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-[left]",
                      seen.system ? "left-[18px]" : "left-0.5",
                    )}
                  />
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
