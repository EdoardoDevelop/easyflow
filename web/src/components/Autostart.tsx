// Avvio automatico dell'app desktop all'accesso a Windows (Impostazioni → Questo dispositivo). La chiave di registro la
// scrive l'app (desktop/src-tauri/src/autostart.rs): qui solo l'interruttore.

import { useEffect, useState } from "react";
import { toast } from "./toast";
import { Card } from "./ui";

interface AutostartState {
  enabled: boolean;
  hidden: boolean;
  other: boolean;
}

export function AutostartCard() {
  const [st, setSt] = useState<AutostartState | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void import("@tauri-apps/api/core").then(({ invoke }) => invoke<AutostartState>("autostart_status").then(setSt));
  }, []);
  const set = async (enabled: boolean, hidden: boolean) => {
    setBusy(true);
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      setSt(await invoke<AutostartState>("autostart_set", { enabled, hidden }));
    } catch (err) {
      toast(String(err), { tone: "error" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="Avvio automatico" bodyClass="p-4 space-y-4">
      {!st ? (
        <p className="text-body-sm text-muted">Controllo…</p>
      ) : (
        <>
          <label className="flex cursor-pointer items-start justify-between gap-4 text-body-md">
            <span>
              <strong>Avvia EasyFlow all'accesso a Windows</strong>
              <span className="block text-body-sm text-muted">
                Così avvisi, dati offline e collegamento con Claude sono pronti appena accendi il PC, senza doverlo aprire tu.
              </span>
              {st.other && (
                <span className="block text-body-sm text-warning-text">
                  L'avvio automatico punta a un'altra copia di EasyFlow: riattivalo per usare questa.
                </span>
              )}
            </span>
            <input
              type="checkbox"
              className="mt-1"
              disabled={busy}
              checked={st.enabled}
              onChange={(e) => void set(e.target.checked, st.enabled ? st.hidden : true)}
            />
          </label>
          {st.enabled && (
            <label className="flex cursor-pointer items-start justify-between gap-4 text-body-md">
              <span>
                <strong>Parti ridotto a icona</strong>
                <span className="block text-body-sm text-muted">
                  Niente finestra all'avvio: EasyFlow resta accanto all'orologio e lo apri da lì quando serve.
                </span>
              </span>
              <input
                type="checkbox"
                className="mt-1"
                disabled={busy}
                checked={st.hidden}
                onChange={(e) => void set(true, e.target.checked)}
              />
            </label>
          )}
        </>
      )}
    </Card>
  );
}
