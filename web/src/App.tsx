import { Route, Routes, useLocation } from "react-router";
import { useSyncStatus, checkServer } from "./lib/local/sync";
import { Layout } from "./components/Layout";
import { DialogsProvider } from "./components/dialogs";
import { Loading } from "./components/ui";
import { useMe } from "./lib/hooks";
import type { ReactNode } from "react";
import { ConnectServer, Login, Setup, Unreachable } from "./pages/Auth";
import { Dashboard } from "./pages/Dashboard";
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
import { Display, DisplayNotConnected } from "./pages/Display";

export function App() {
  const sync = useSyncStatus();
  // Schermo in ufficio: la pagina /schermo, oppure un dispositivo collegato con una chiave «schermo».
  const wall = useLocation().pathname.startsWith("/schermo") || sync.display;

  if (wall && (sync.phase === "login" || (sync.phase === "ready" && sync.needsLogin))) {
    return <DisplayNotConnected revoked={sync.needsLogin || sync.display} />;
  }

  switch (sync.phase) {
    case "loading":
      return <Loading />;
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
            <Route index element={<Dashboard />} />
            <Route path="backlog" element={<Backlog />} />
            <Route path="lavori" element={<AllWork />} />
            <Route path="lavori/:id" element={<WorkItemPage />} />
            <Route path="timeline" element={<Timeline />} />
            <Route path="gantt" element={<Gantt />} />
            <Route path="progetti" element={<Projects />} />
            <Route path="progetti/:id" element={<ProjectPage />} />
            <Route path="clienti" element={<CustomersPage />} />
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
