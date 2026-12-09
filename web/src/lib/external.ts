// Collegamenti verso altri siti (Zammad, Microsoft, link nei commenti…).
//
// Nell'app desktop la finestra di EasyFlow non apre schede nuove: `target="_blank"` e `window.open` verso un altro
// indirizzo non farebbero niente. Lì si aprono nel browser predefinito di Windows (plugin opener di Tauri).
// Nella versione web non cambia nulla.

import { isDesktop } from "./config";

const EXTERNAL = /^(https?:|mailto:|tel:)/i;

/** Apre un indirizzo fuori da EasyFlow: nel browser di sistema (desktop) o in una scheda nuova (web). */
export async function openExternal(url: string): Promise<void> {
  if (isDesktop) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } else {
    window.open(url, "_blank", "noopener");
  }
}

/** Solo desktop: i link e `window.open` verso altri siti passano dal browser di sistema. */
export function routeExternalLinks(): void {
  if (!isDesktop) return;
  const outside = (href: string, newTab: boolean) => {
    if (!EXTERNAL.test(href)) return false;
    try {
      return newTab || new URL(href).origin !== location.origin;
    } catch {
      return false;
    }
  };
  const open = (url: string) => void openExternal(url).catch((e) => console.warn("EasyFlow: collegamento non aperto", e));
  // In coda (fase di risalita): i Link interni di React Router hanno già fermato il clic e qui si saltano.
  document.addEventListener("click", (e) => {
    if (e.defaultPrevented || e.button !== 0) return;
    const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
    if (!a || a.hasAttribute("download") || !outside(a.href, a.target === "_blank")) return;
    e.preventDefault();
    open(a.href);
  });
  const native = window.open.bind(window);
  window.open = (url?: string | URL, target?: string, features?: string) => {
    const href = url ? new URL(String(url), location.href).href : "";
    if (outside(href, !target || !["_self", "_top", "_parent"].includes(target))) {
      open(href);
      return null;
    }
    return native(url, target, features);
  };
}
