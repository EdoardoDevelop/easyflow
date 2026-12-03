import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App } from "./App";
import { isDesktop } from "./lib/config";
import { initSession, onDataChange } from "./lib/local/sync";
import "./index.css";
import { applyTheme } from "./lib/theme";

applyTheme();

// Le letture arrivano dalla copia locale: niente pause quando il dispositivo è offline,
// e si ricarica solo quando i dati locali cambiano (modifica o sincronizzazione).
const queryClient = new QueryClient({
  defaultOptions: {
    queries: { networkMode: "always", staleTime: Infinity, refetchOnWindowFocus: false, retry: false },
    mutations: { networkMode: "always" },
  },
});
onDataChange(() => void queryClient.invalidateQueries());
void initSession();

// PWA: la versione web servita dalla VPS si installa e si apre anche senza rete.
if (!isDesktop && import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch((e) => console.warn("TeamFlow: service worker non registrato", e));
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
