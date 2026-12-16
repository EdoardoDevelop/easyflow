import { NewWorkItemPage } from "./components/WorkItemForm";
import { Navigate, Route, Routes, useLocation } from "react-router";
import { useSyncStatus, checkServer } from "./lib/local/sync";
import { Layout } from "./components/Layout";
import { DialogsProvider } from "./components/dialogs";
import { Button, Loading } from "./components/ui";
import { Suspense, lazy, useEffect, useState } from "react";
import { useAi } from "./lib/ai/prefs";
import { useAiConfigured } from "./lib/ai/configured";
import { useMe } from "./lib/hooks";
import type { ReactNode } from "react";
import { ConnectServer, Login, Setup, Unreachable } from "./pages/Auth";
import { MyDay } from "./pages/MyDay";
import { Backlog } from "./pages/Backlog";
import { AllWork } from "./pages/AllWork";
import { WorkItemPage } from "./pages/WorkItem";
import { Timeline } from "./pages/Timeline";
import { Gantt } from "./pages/Gantt";
import { Projects } from "./pages/Projects";
import { ProjectPage } from "./pages/Project";
import { Team } from "./pages/Team";
import { Workload } from "./pages/Workload";
import { Timesheets } from "./pages/Timesheets";
import { ArchivePage } from "./pages/Archive";
import { SettingsPage } from "./pages/Settings";
import { CustomersPage } from "./pages/Customers";
import { TicketPage, TicketsPage } from "./pages/Tickets";
import { Display, DisplayNotConnected } from "./pages/Display";

// L'assistente (con il client di Claude) si carica solo quando serve.
const AssistantPage = lazy(() => import("./pages/Assistant").then((m) => ({ default: m.AssistantPage })));

/** Pagina iniziale: l'assistente se la persona l'ha scelto come cuore di EasyFlow, altrimenti «Oggi». */
function Home() {
  const me = useMe().data!;
  const ai = useAi(me.id).data;
  if (useAiConfigured(me.id) === true && ai?.prefs.home) {
    return (
      <Suspense fallback={<Loading />}>
        <AssistantPage />
      </Suspense>
    );
  }
  return <MyDay />;
}

/** «/assistente» solo con l'assistente configurato: altrimenti si va a configurarlo nelle impostazioni. */
function AssistantGate() {
  const me = useMe().data!;
  const ok = useAiConfigured(me.id);
  if (ok === undefined) return <Loading />;
  if (!ok) return <Navigate to="/impostazioni?sezione=assistente" replace />;
  return (
    <Suspense fallback={<Loading />}>
      <AssistantPage />
    </Suspense>
  );
}

export function App() {
  const sync = useSyncStatus();
  // Schermo in ufficio: la pagina /schermo, oppure un dispositivo collegato con una chiave «schermo».
  const onWallPage = useLocation().pathname.startsWith("/schermo");
  const wall = onWallPage || (sync.display && sync.phase === "ready");

  // Sulla pagina /schermo senza accesso valido: spiegazione, non il modulo di accesso (lo schermo non ha tastiera).
  if (onWallPage && (sync.phase === "login" || (sync.phase === "ready" && sync.needsLogin))) {
    return <DisplayNotConnected revoked={sync.displayRevoked || sync.needsLogin} />;
  }

  switch (sync.phase) {
    case "loading":
      return <Starting />;
    case "connect":
      return <ConnectServer />;
    case "unreachable":
      return <Unreachable onRetry={() => void checkServer()} />;
    case "setup":
      return <Setup />;
    case "login":
      return <Login />;
  }
  // Sessione scaduta: si accede di nuovo senza perdere le modifiche in coda.
  if (sync.needsLogin) return <Login expired />;

  if (wall) {
    return (
      <WhenProfileLoaded>
        <Display />
      </WhenProfileLoaded>
    );
  }

  return (
    <DialogsProvider>
      <WhenProfileLoaded>
        <Routes>
          <Route element={<Layout />}>
            <Route index element={<Home />} />
            <Route path="dashboard" element={<Navigate to="/oggi" replace />} />
            <Route path="assistente" element={<AssistantGate />} />
            <Route path="oggi" element={<MyDay />} />
            <Route path="da-fare" element={<Backlog />} />
            <Route path="backlog" element={<Navigate to="/da-fare" replace />} />
            <Route path="lavori" element={<AllWork />} />
            <Route path="lavori/nuovo" element={<NewWorkItemPage />} />
            <Route path="lavori/:id" element={<WorkItemPage />} />
            <Route path="timeline" element={<Timeline />} />
            <Route path="gantt" element={<Gantt />} />
            <Route path="progetti" element={<Projects />} />
            <Route path="progetti/:id" element={<ProjectPage />} />
            <Route path="clienti" element={<CustomersPage />} />
            <Route path="ticket" element={<TicketsPage />} />
            <Route path="ticket/:id" element={<TicketPage />} />
            <Route path="team" element={<Team />} />
            <Route path="team/carico" element={<Workload />} />
            <Route path="timesheet" element={<Timesheets />} />
            <Route path="archivio" element={<ArchivePage />} />
            <Route path="impostazioni" element={<SettingsPage />} />
            <Route path="*" element={<div className="py-20 text-center text-muted">Pagina non trovata.</div>} />
          </Route>
        </Routes>
      </WhenProfileLoaded>
    </DialogsProvider>
  );
}

/** Le pagine danno per scontato il profilo: al primo download dei dati si aspetta che arrivi. */
function WhenProfileLoaded({ children }: { children: ReactNode }) {
  return useMe().data ? children : <Loading />;
}

/** Avvio: se dopo qualche secondo è ancora fermo (archivio del browser bloccato da un'altra scheda, rete lenta) si offre di ricaricare. */
function Starting() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 10_000);
    return () => clearTimeout(t);
  }, []);
  if (!slow) return <Loading />;
  return (
    <div className="mx-auto max-w-md px-6 py-16 text-center">
      <p className="text-title-md font-semibold">L'avvio sta impiegando più del solito</p>
      <p className="mt-2 text-body-md text-muted">
        Di solito dipende da un'altra scheda di EasyFlow aperta che tiene occupati i dati del browser, oppure da una connessione lenta.
        Chiudi le altre schede di EasyFlow e ricarica.
      </p>
      <Button className="mt-4" variant="primary" onClick={() => location.reload()}>
        Ricarica
      </Button>
    </div>
  );
}
