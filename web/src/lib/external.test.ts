// @vitest-environment happy-dom
// @vitest-environment-options {"url":"http://tauri.localhost/"}
// Nell'app desktop i link verso altri siti vanno al browser di sistema; quelli interni restano in EasyFlow.

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const opened = vi.hoisted(() => [] as string[]);
vi.mock("./config", () => ({ isDesktop: true }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: async (u: string) => void opened.push(u) }));

const click = (attrs: Record<string, string>, prevented = false) => {
  const a = document.createElement("a");
  for (const [k, v] of Object.entries(attrs)) a.setAttribute(k, v);
  a.innerHTML = "<span>testo</span>";
  document.body.append(a);
  if (prevented) a.addEventListener("click", (e) => e.preventDefault());
  const e = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
  a.firstElementChild!.dispatchEvent(e);
  a.remove();
  return e.defaultPrevented;
};
const settle = () => new Promise((r) => setTimeout(r, 0));
// happy-dom, dopo un clic su un link, «naviga» chiamando window.open anche se il clic è stato fermato: nelle prove dei
// clic la si mette da parte, così si conta solo quello che fa il nostro gestore.
let routedOpen: typeof window.open;

describe("collegamenti esterni nell'app desktop", () => {
  beforeAll(async () => {
    const { routeExternalLinks } = await import("./external");
    routeExternalLinks();
    routedOpen = window.open;
  });
  beforeEach(() => {
    opened.splice(0);
    window.open = () => null;
  });

  it("apre nel browser i link verso altri siti", async () => {
    expect(click({ href: "https://zammad.example.test/#ticket/zoom/5", target: "_blank" })).toBe(true);
    expect(click({ href: "mailto:help@example.test" })).toBe(true);
    await settle();
    expect(opened).toEqual(["https://zammad.example.test/#ticket/zoom/5", "mailto:help@example.test"]);
  });

  it("lascia stare i link interni, quelli già gestiti e i download", async () => {
    expect(click({ href: "/impostazioni" })).toBe(false);
    expect(click({ href: "/lavori", target: "_self" }, true)).toBe(true);
    expect(click({ href: "https://altro.example.test/file.pdf", download: "file.pdf" })).toBe(false);
    await settle();
    expect(opened).toEqual([]);
  });

  it("window.open verso un altro sito passa dal browser", async () => {
    expect(routedOpen("https://login.example.test/authorize?x=1", "_blank", "popup")).toBeNull();
    routedOpen("/schermo", "_self");
    await settle();
    expect(opened).toEqual(["https://login.example.test/authorize?x=1"]);
  });
});
