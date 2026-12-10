// Modalità VPN dell'app desktop (facoltativa, per dispositivo).
//
// Se il server EasyFlow si raggiunge solo in VPN, quando non risponde compare «Collega VPN»: l'app avvia il client
// OpenVPN installato sul PC (OpenVPN GUI o OpenVPN Connect, comandi in desktop/src-tauri/src/vpn.rs) e riprova la
// sincronizzazione finché il server torna raggiungibile. Spenta (predefinito) non cambia nulla.

import { useSyncExternalStore } from "react";
import { isDesktop } from "./config";

export type VpnClient = "auto" | "gui" | "connect";

export interface VpnSettings {
  on: boolean;
  client: VpnClient;
  /** OpenVPN GUI: nome del file .ovpn senza estensione. OpenVPN Connect: ID del profilo. Vuoto = apre il programma. */
  profile: string;
}

const KEY = "ef_vpn";
const OFF: VpnSettings = { on: false, client: "auto", profile: "" };
const listeners = new Set<() => void>();
let cached: VpnSettings | null = null;

export function getVpn(): VpnSettings {
  if (cached) return cached;
  try {
    cached = { ...OFF, ...(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<VpnSettings>) };
  } catch {
    cached = OFF;
  }
  return cached;
}

export function setVpn(v: Partial<VpnSettings>) {
  cached = { ...getVpn(), ...v };
  try {
    localStorage.setItem(KEY, JSON.stringify(cached));
  } catch {
    /* archiviazione non disponibile */
  }
  listeners.forEach((l) => l());
}

export function useVpn(): VpnSettings {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    getVpn,
    getVpn,
  );
}

/** La modalità VPN conta solo nell'app desktop. */
export const vpnActive = (v: VpnSettings) => isDesktop && v.on;

export async function vpnClients(): Promise<{ gui: boolean; connect: boolean }> {
  if (!isDesktop) return { gui: false, connect: false };
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke("vpn_clients");
}

/** Avvia il client OpenVPN, poi richiama `retry` ogni 3 secondi per un minuto o finché restituisce true. */
export async function connectVpn(retry: () => Promise<boolean>): Promise<boolean> {
  const v = getVpn();
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("vpn_connect", { client: v.client, profile: v.profile });
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    if (await retry()) return true;
  }
  return false;
}
