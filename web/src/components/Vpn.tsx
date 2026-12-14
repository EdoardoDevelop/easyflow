// Modalità VPN dell'app desktop: scheda in Impostazioni → Questo dispositivo e pulsante «Collega VPN» quando il
// server non risponde (barra in alto e schermata «Server non raggiungibile»). Logica in lib/vpn.ts.

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, ShieldCheck } from "lucide-react";
import { isDesktop } from "../lib/config";
import { checkServer, getStatus, syncNow, useSyncStatus } from "../lib/local/sync";
import { connectVpn, setVpn, useVpn, vpnActive, vpnClients, type VpnClient } from "../lib/vpn";
import { toast } from "./toast";
import { Button, Card, Field, cx } from "./ui";

function useConnect(retry: () => Promise<boolean>) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const ok = await connectVpn(retry);
      toast(ok ? "VPN collegata: EasyFlow è di nuovo in linea" : "Il server non risponde ancora: controlla la finestra di OpenVPN", {
        tone: ok ? undefined : "error",
      });
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "error" });
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}

const retrySync = async () => {
  await syncNow().catch(() => undefined);
  return getStatus().online;
};

const retryServer = async () => {
  await checkServer();
  return getStatus().phase !== "unreachable";
};

/** Barra in alto: compare solo in modalità VPN e quando il server non risponde. */
export function VpnButton() {
  const v = useVpn();
  const s = useSyncStatus();
  const { busy, run } = useConnect(retrySync);
  if (!vpnActive(v) || (s.online && !busy)) return null;
  return (
    <Button size="sm" onClick={() => void run()} disabled={busy} title="Il server non risponde: avvia OpenVPN">
      {busy ? <Loader2 size={14} className="animate-spin" /> : <ShieldCheck size={14} />}
      <span className="hidden sm:inline">{busy ? "Collego la VPN…" : "Collega VPN"}</span>
    </Button>
  );
}

/** Schermata «Server non raggiungibile» (prima sincronizzazione). */
export function VpnRetry() {
  const v = useVpn();
  const { busy, run } = useConnect(retryServer);
  if (!vpnActive(v)) return null;
  return (
    <Button className="w-full" onClick={() => void run()} disabled={busy}>
      {busy ? <Loader2 size={16} className="animate-spin" /> : <ShieldCheck size={16} />}{" "}
      {busy ? "Collego la VPN…" : "Collega VPN e riprova"}
    </Button>
  );
}

const CLIENTS: { value: VpnClient; label: string }[] = [
  { value: "auto", label: "Quello installato" },
  { value: "gui", label: "OpenVPN GUI" },
  { value: "connect", label: "OpenVPN Connect" },
];

/** Impostazioni → Questo dispositivo. */
export function VpnCard() {
  const v = useVpn();
  const found = useQuery({ queryKey: ["vpn-clients"], queryFn: vpnClients, enabled: isDesktop && v.on, retry: false });
  const [profile, setProfile] = useState(v.profile);
  useEffect(() => setProfile(v.profile), [v.profile]);
  const f = found.data;
  const kind = v.client === "auto" ? (f?.gui ? "gui" : f?.connect ? "connect" : null) : v.client;

  return (
    <Card title="Connessione tramite VPN" bodyClass="p-4 space-y-4">
      {!isDesktop ? (
        <p className="text-body-md text-muted">
          Se il server si raggiunge solo in VPN, collega la VPN (OpenVPN Connect su telefono e PC) prima di aprire EasyFlow. Nell'app
          desktop per Windows puoi farla avviare da EasyFlow.
        </p>
      ) : (
        <>
          <label className="flex cursor-pointer items-start justify-between gap-4 text-body-md">
            <span>
              <strong>Il server si raggiunge solo in VPN</strong>
              <span className="block text-body-sm text-muted">
                Quando EasyFlow non riesce a contattare il server compare «Collega VPN», che avvia OpenVPN su questo PC. Spenta, non cambia
                nulla.
              </span>
            </span>
            <input type="checkbox" className="mt-1" checked={v.on} onChange={(e) => setVpn({ on: e.target.checked })} />
          </label>
          {v.on && (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label="Programma VPN">
                  <select className="input" value={v.client} onChange={(e) => setVpn({ client: e.target.value as VpnClient })}>
                    {CLIENTS.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field
                  label={kind === "connect" ? "ID del profilo" : "Nome del profilo"}
                  hint={kind === "connect" ? "Facoltativo" : "Il file .ovpn, senza estensione"}
                >
                  <input
                    className="input"
                    value={profile}
                    placeholder={kind === "connect" ? "Vuoto = apre OpenVPN Connect" : "es. ufficio"}
                    onChange={(e) => setProfile(e.target.value)}
                    onBlur={() => setVpn({ profile: profile.trim() })}
                  />
                </Field>
              </div>
              <p className={cx("text-body-sm", f && !f.gui && !f.connect ? "text-danger-text" : "text-muted")}>
                {!f
                  ? "Cerco OpenVPN su questo PC…"
                  : !f.gui && !f.connect
                    ? "Su questo PC non trovo né OpenVPN GUI né OpenVPN Connect: installane uno con il profilo aziendale."
                    : `Trovato: ${[f.gui && "OpenVPN GUI", f.connect && "OpenVPN Connect"].filter(Boolean).join(" e ")}.`}{" "}
                {kind === "connect"
                  ? "Con OpenVPN Connect, senza ID si apre il programma e si preme Connetti; l'ID del profilo si legge con «OpenVPNConnect.exe --list-profiles»."
                  : kind === "gui"
                    ? "Con OpenVPN GUI il profilo si collega da solo (se chiede la password, la scrivi nella sua finestra)."
                    : ""}
              </p>
            </>
          )}
        </>
      )}
    </Card>
  );
}
