// Filtri e scelte di una pagina che restano tornando indietro (per esempio dopo aver aperto un lavoro dalla tabella).
// Tenuti in sessionStorage: valgono per questa scheda finché resta aperta, non si portano su altri dispositivi.

import { useEffect, useState, type Dispatch, type SetStateAction } from "react";

const PREFIX = "ef-sticky:";

export function useSticky<T>(key: string, initial: T): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = sessionStorage.getItem(PREFIX + key);
      return raw === null ? initial : (JSON.parse(raw) as T);
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try {
      sessionStorage.setItem(PREFIX + key, JSON.stringify(value));
    } catch {
      /* pieno o non disponibile */
    }
  }, [key, value]);
  return [value, setValue];
}
