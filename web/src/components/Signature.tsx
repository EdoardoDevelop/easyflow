// Impostazioni → Collegamenti: la firma delle email ai clienti dei ticket (lib/signature.ts).

import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { PenLine } from "lucide-react";
import { cleanHtml, isEmptyHtml } from "../lib/richtext";
import { SIGNATURE_LABEL, saveMySignature, useMySignature, type SignatureMode } from "../lib/signature";
import { RichEditor } from "./RichEditor";
import { toast } from "./toast";
import { Button, Card, ErrorBox } from "./ui";

const HINT: Record<SignatureMode, string> = {
  group: "Quella impostata in Zammad per il gruppo del ticket: cambia da gruppo a gruppo e la gestisce chi amministra Zammad.",
  mine: "Scritta qui o incollata da Outlook (copia la firma da un'email inviata), anche con il logo.",
  none: "Le email partono senza firma.",
};

export function SignatureCard() {
  const qc = useQueryClient();
  const current = useMySignature().data;
  const [mode, setMode] = useState<SignatureMode>(current.mode);
  const [html, setHtml] = useState(current.html);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    setMode(current.mode);
    setHtml(current.html);
  }, [current.mode, current.html]);
  const changed = mode !== current.mode || html !== current.html;

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const clean = isEmptyHtml(html) ? "" : cleanHtml(html).html;
      if (mode === "mine" && !clean) throw new Error("Scrivi o incolla la tua firma, oppure scegli un'altra opzione");
      qc.setQueryData(["my-signature"], await saveMySignature({ mode, html: clean }));
      toast("Firma salvata");
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Firma delle email ai clienti" icon={PenLine} tone="blue" bodyClass="p-4 space-y-4">
      <p className="text-body-md">
        Va in fondo alle email che mandi dai ticket (anche quelle scritte dall'assistente). La scegli qui per tutte e la puoi cambiare per
        la singola email mentre scrivi.
      </p>
      <div className="space-y-2" role="radiogroup" aria-label="Firma">
        {(["group", "mine", "none"] as const).map((m) => (
          <label key={m} className="flex cursor-pointer items-start gap-2 text-body-md">
            <input type="radio" className="mt-1" checked={mode === m} onChange={() => setMode(m)} />
            <span>
              <strong>{SIGNATURE_LABEL[m]}</strong>
              <span className="block text-body-sm text-muted">{HINT[m]}</span>
            </span>
          </label>
        ))}
      </div>
      {mode === "mine" && (
        <div>
          <RichEditor
            ariaLabel="La mia firma"
            placeholder="Mario Rossi · Assistenza tecnica · tel. …  (oppure incolla la firma da Outlook)"
            value={html}
            onChange={setHtml}
          />
          <p className="mt-1 text-body-sm text-muted">
            Segnaposto come in Zammad: #{"{user.firstname}"}, #{"{user.lastname}"}, #{"{user.email}"}, #{"{user.phone}"}, #
            {"{ticket.number}"}. Se il logo non si incolla insieme al testo, aggiungilo con il pulsante immagine.
          </p>
        </div>
      )}
      <ErrorBox error={error} />
      <div className="flex justify-end">
        <Button variant="primary" disabled={busy || !changed} onClick={() => void save()}>
          {busy ? "Salvo…" : "Salva la firma"}
        </Button>
      </div>
    </Card>
  );
}
