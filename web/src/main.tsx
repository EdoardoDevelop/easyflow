import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App } from "./App";
import { isDesktop } from "./lib/config";
import { initSession, onDataChange } from "./lib/local/sync";
import { invalidateLocal } from "./lib/hooks";
import "./index.css";
import { applyTheme } from "./lib/theme";
import { routeExternalLinks } from "./lib/external";

applyTheme();
routeExternalLinks();

// Le letture arrivano dalla copia locale: niente pause quando il dispositivo è offline,
// e si ricarica solo quando i dati locali cambiano (modifica o sincronizzazione).
const queryClient = new QueryClient({
  defaultOptions: {
    queries: { networkMode: "always", staleTime: Infinity, refetchOnWindowFocus: false, retry: false },
    mutations: { networkMode: "always" },
  },
});
onDataChange(() => void invalidateLocal(queryClient));
void initSession();
// Collegamento di uno schermo incollato nella stessa scheda già aperta su /schermo: cambia solo la parte dopo «#»
// e il browser non ricarica la pagina; si ricarica qui, così la nuova chiave viene letta all'avvio.
window.addEventListener("hashchange", () => {
  if (/(?:^#|&)k=efk_/.test(location.hash)) location.reload();
});

// PWA: la versione web servita dalla VPS si installa e si apre anche senza rete.
if (!isDesktop && import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch((e) => console.warn("EasyFlow: service worker non registrato", e));
  });
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
