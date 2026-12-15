// Un solo token di Zammad: l'app desktop tiene la copia di quello collegato sul server (followServer in zammadDirect.ts).

import { describe, expect, it, vi } from "vitest";

vi.mock("./config", async (orig) => ({ ...(await orig<typeof import("./config")>()), isDesktop: true }));

import { directAccess, followServer, type DeviceToken } from "./zammadDirect";

const tok = (since: string, token = "token-di-prova-finto"): DeviceToken => ({
  url: "https://z.example",
  token,
  me: 5,
  name: "Edo M",
  since,
});
const status = (since: string | null, connected = true) => ({ url: "https://z.example", connected, name: "Edo M", since });

describe("copia del token sul dispositivo", () => {
  it("arriva dal server, si rinnova solo quando cambia e sparisce quando si scollega", async () => {
    const fetchToken = vi.fn(async () => tok("2026-12-15T08:00:00Z"));
    await followServer(status("2026-12-15T08:00:00Z"), fetchToken);
    expect(directAccess()).toMatchObject({ url: "https://z.example", token: "token-di-prova-finto", me: 5 });

    await followServer(status("2026-12-15T08:00:00Z"), fetchToken);
    expect(fetchToken).toHaveBeenCalledTimes(1);

    await followServer(status("2026-12-15T09:00:00Z"), async () => tok("2026-12-15T09:00:00Z", "token-nuovo-finto"));
    expect(directAccess()?.token).toBe("token-nuovo-finto");

    await followServer(status(null, false), fetchToken);
    expect(directAccess()).toBeNull();
  });
});
