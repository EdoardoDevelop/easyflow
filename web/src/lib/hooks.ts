import { useEffect, useMemo } from "react";
import { useNavigate } from "react-router";
import { localGet, resolveTempId, useSyncStatus } from "./local/sync";
import type { DisplayScreen, SavedView } from "./local/replica";
import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  api,
  qs,
  type Activity,
  type CategoryDef,
  type Customer,
  type Project,
  type ProjectDetail,
  type Settings,
  type Task,
  type TimeEntry,
  type User,
  type WorkItem,
  type WorkItemDetail,
} from "./api";

/**
 * Query servita dalla copia locale: il primo valore è letto subito (niente caricamento),
 * poi si aggiorna a ogni modifica o sincronizzazione.
 */
function local<T>(queryKey: unknown[], path: string) {
  return {
    queryKey,
    queryFn: () => api.get<T>(path),
    initialData: () => {
      try {
        return localGet<T>(path);
      } catch {
        return undefined;
      }
    },
  };
}

export const useMe = () => useQuery(local<User>(["me"], "/auth/me"));

export const useUsers = () => useQuery(local<User[]>(["users"], "/users"));
export const useCategoryDefs = () => useQuery(local<CategoryDef[]>(["categories"], "/categories"));

/** Categorie: tutte (anche archiviate, per filtri e lavori vecchi), attive (per i nuovi lavori) e ricerca per chiave. */
export function useCategories() {
  const all = useCategoryDefs().data ?? [];
  return useMemo(() => {
    const byKey = new Map(all.map((c) => [c.key, c]));
    const active = all.filter((c) => !c.archived);
    return {
      all,
      active,
      get: (key: string | null | undefined) => (key ? byKey.get(key) : undefined),
      name: (key: string) => byKey.get(key)?.name ?? key,
      /** Categoria proposta per un nuovo lavoro. */
      fallback: (active.find((c) => c.key === "assistance") ?? active[0])?.key ?? "internal",
      /** Opzioni per i filtri: tutte le categorie, le archiviate in fondo. */
      filterOptions: [...active, ...all.filter((c) => c.archived)].map((c) => ({
        value: c.key,
        label: c.archived ? `${c.name} (archiviata)` : c.name,
      })),
    };
  }, [all]);
}

export const useCustomers = () => useQuery(local<Customer[]>(["customers"], "/customers"));
export const useProjects = () => useQuery(local<Project[]>(["projects"], "/projects"));
export const useProject = (id: number) => useQuery(local<ProjectDetail>(["project", id], `/projects/${id}`));

export type Scope = "active" | "archive" | "all";
export const useItems = (scope: Scope = "active", projectId?: number) =>
  useQuery(local<WorkItem[]>(["items", scope, projectId ?? null], `/work-items${qs({ scope, project_id: projectId })}`));
export const useItem = (id: number) => useQuery(local<WorkItemDetail>(["item", id], `/work-items/${id}`));

export const useTasks = (projectId?: number) =>
  useQuery(local<Task[]>(["tasks", projectId ?? null], `/tasks${qs({ project_id: projectId })}`));

export const useTime = (params: { user_id?: number; work_item_id?: number; from?: string; to?: string }) =>
  useQuery(local<TimeEntry[]>(["time", params], `/time-entries${qs(params)}`));

export const useActivity = (params: { limit?: number; project_id?: number; work_item_id?: number }) =>
  useQuery(local<Activity[]>(["activity", params], `/activity${qs(params)}`));

/** Viste salvate di «Tutti i lavori»: personali, uguali su tutti i propri dispositivi. */
export const useSavedViews = () => useQuery(local<SavedView[]>(["views"], "/views"));

export const useSettings = () => useQuery(local<Settings>(["settings"], "/settings"));
/** Impostazioni proprie di questo schermo in ufficio (null se il dispositivo non è uno schermo). */
export const useDisplayScreen = () => useQuery(local<DisplayScreen | null>(["display-screen"], "/display-screen"));

/**
 * Mutazione generica: al termine ricarica le viste. Non si aspetta il ricaricamento: la modifica è già nella copia
 * locale, e chi chiama (chiudere la finestra, mostrare «Salvato») non deve attendere altro.
 */
export function useAction<TArgs, TResult = unknown>(fn: (args: TArgs) => Promise<TResult>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => void invalidateLocal(qc),
  });
}

/**
 * Ricarica le viste servite dalla copia locale. Le query che leggono dalla rete (allegati, chiavi, schermi) sono
 * escluse: hanno i loro tempi e ricaricarle a ogni modifica rallenterebbe tutto con giri sulla rete.
 */
export function invalidateLocal(qc: QueryClient) {
  return qc.invalidateQueries({ predicate: (q) => !q.meta?.network });
}

/** Mappe id → oggetto per utenti, progetti e clienti. */
export function useLookups() {
  const users = useUsers().data ?? [];
  const projects = useProjects().data ?? [];
  const customers = useCustomers().data ?? [];
  return useMemo(() => {
    const user = new Map(users.map((u) => [u.id, u]));
    const project = new Map(projects.map((p) => [p.id, p]));
    const customer = new Map(customers.map((c) => [c.id, c]));
    return {
      users,
      activeUsers: users.filter((u) => u.active),
      /** Clienti selezionabili per nuovi lavori e progetti (non archiviati). */
      activeCustomers: customers.filter((c) => !c.archived),
      projects,
      customers,
      user: (id: number | null | undefined) => (id ? user.get(id) : undefined),
      project: (id: number | null | undefined) => (id ? project.get(id) : undefined),
      customer: (id: number | null | undefined) => (id ? customer.get(id) : undefined),
    };
  }, [users, projects, customers]);
}

/**
 * Pagina aperta su un elemento creato offline (id negativo): quando il server gli assegna
 * l'id definitivo, l'indirizzo viene aggiornato.
 */
export function useResolvedId(id: number, base: string) {
  const navigate = useNavigate();
  const { pending, syncedAt } = useSyncStatus();
  useEffect(() => {
    const real = resolveTempId(id);
    if (real !== undefined) navigate(`${base}/${real}`, { replace: true });
  }, [id, base, navigate, pending, syncedAt]);
}
