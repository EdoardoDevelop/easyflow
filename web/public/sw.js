// Service worker di EasyFlow (PWA): l'interfaccia si apre anche senza rete.
// I dati NON passano da qui: /api va sempre al server, la copia offline sta in IndexedDB.

const CACHE = "easyflow-shell-v1";
const STATIC = ["/", "/manifest.webmanifest", "/favicon.svg", "/icons/icon-192.png", "/icons/icon-512.png", "/icons/apple-touch-icon.png"];

/** File /assets/... citati da index.html (nomi con hash, quindi immutabili). */
function assetsOf(html) {
  return [...new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]))];
}

/** Salva index.html e i suoi asset; elimina gli asset delle versioni precedenti. */
async function cacheShell(response) {
  const cache = await caches.open(CACHE);
  const html = await response.clone().text();
  const assets = assetsOf(html);
  await cache.put("/", response.clone());
  await Promise.all(
    assets.map(async (url) => {
      if (!(await cache.match(url))) {
        const r = await fetch(url);
        if (r.ok) await cache.put(url, r);
      }
    }),
  );
  for (const req of await cache.keys()) {
    const path = new URL(req.url).pathname;
    if (path.startsWith("/assets/") && !assets.includes(path)) await cache.delete(req);
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await Promise.all(STATIC.filter((u) => u !== "/").map((u) => cache.add(u).catch(() => {})));
      const index = await fetch("/", { cache: "no-store" });
      if (index.ok) await cacheShell(index);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  // Controllo della versione pubblicata (schermi in ufficio): sempre dalla rete, mai in cache.
  if (url.searchParams.has("versione")) return;

  // Pagine dell'app: prima la rete (versione aggiornata), poi la copia salvata.
  if (req.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const res = await fetch(req, { cache: "no-store" });
          if (res.ok && (res.headers.get("content-type") || "").includes("text/html")) {
            event.waitUntil(cacheShell(res.clone()).catch(() => {}));
          }
          return res;
        } catch {
          const cached = await caches.match("/");
          return cached || new Response("EasyFlow non è disponibile offline: aprilo una volta con la rete.", { status: 503 });
        }
      })(),
    );
    return;
  }

  // Asset con hash: prima la cache.
  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      (async () => {
        const cached = await caches.match(req);
        if (cached) return cached;
        const res = await fetch(req);
        if (res.ok) {
          const cache = await caches.open(CACHE);
          await cache.put(req, res.clone());
        }
        return res;
      })(),
    );
    return;
  }

  // Altri file statici (icone, manifest): copia salvata subito, aggiornata in background.
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const cached = await cache.match(req);
      const fresh = fetch(req)
        .then((res) => {
          if (res.ok) cache.put(req, res.clone());
          return res;
        })
        .catch(() => undefined);
      return cached || (await fresh) || new Response("", { status: 504 });
    })(),
  );
});

// Notifica push dal server (avvisi e promemoria), anche con EasyFlow chiuso. Se EasyFlow è aperto e in primo
// piano non serve: l'avviso è già nel campanello.
self.addEventListener("push", (event) => {
  let d = {};
  try {
    d = event.data ? event.data.json() : {};
  } catch {
    d = { body: event.data ? event.data.text() : "" };
  }
  event.waitUntil(
    (async () => {
      const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      if (wins.some((w) => w.focused && w.visibilityState === "visible")) return;
      await self.registration.showNotification(d.title || "EasyFlow", {
        body: d.body || "",
        tag: d.tag,
        icon: "/icons/icon-192.png",
        badge: "/icons/icon-192.png",
        data: { url: d.url || "/" },
      });
    })(),
  );
});

// Il browser ha rinnovato l'iscrizione: la si ripresenta al server alla prossima apertura (`refreshPush`).

// Clic su una notifica degli avvisi: si torna a EasyFlow (finestra già aperta, se c'è) sulla pagina indicata.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil(
    (async () => {
      const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const win = wins.find((w) => new URL(w.url).origin === self.location.origin);
      if (win) {
        await win.focus();
        if ("navigate" in win) await win.navigate(url).catch(() => undefined);
        return;
      }
      await self.clients.openWindow(url);
    })(),
  );
});
