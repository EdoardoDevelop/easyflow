import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, FileText, ImageIcon, Paperclip, Trash2, Upload } from "lucide-react";
import {
  attachmentUrl,
  deleteAttachment,
  fmtSize,
  isImage,
  listAttachments,
  uploadAttachment,
  MAX_MB,
  type Attachment,
} from "../lib/attachments";
import { fmtAgo } from "../lib/dates";
import { useMe } from "../lib/hooks";
import { useSyncStatus } from "../lib/local/sync";
import { ask } from "./confirm";
import { toast } from "./toast";
import { Button, Card, cx } from "./ui";

/**
 * Allegati di un lavoro: si aggiungono scegliendo i file, trascinandoli sulla scheda o incollando uno
 * screenshot (Ctrl+V) mentre la pagina è aperta. Solo online.
 */
export function Attachments({ itemId }: { itemId: number }) {
  const me = useMe().data!;
  const online = useSyncStatus().online;
  const qc = useQueryClient();
  const key = ["attachments", itemId];
  const q = useQuery({
    queryKey: key,
    queryFn: () => listAttachments(itemId),
    enabled: itemId > 0,
    staleTime: 30_000,
    retry: false,
    meta: { network: true },
  });
  const [busy, setBusy] = useState(0);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const upload = async (files: File[]) => {
    if (!files.length) return;
    if (itemId < 0) return toast("Il lavoro non è ancora arrivato al server: riprova tra poco.", { tone: "error" });
    setBusy((b) => b + files.length);
    for (const f of files) {
      try {
        await uploadAttachment(itemId, f);
      } catch (e) {
        toast(e instanceof Error ? e.message : String(e), { tone: "error" });
      } finally {
        setBusy((b) => b - 1);
      }
    }
    await qc.invalidateQueries({ queryKey: key });
    toast(files.length === 1 ? `«${files[0].name || "Immagine"}» allegato` : `${files.length} file allegati`);
  };

  // Incolla (Ctrl+V) di immagini o file mentre non si sta scrivendo in un campo.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && ["INPUT", "TEXTAREA"].includes(el.tagName)) return;
      const files = [...(e.clipboardData?.files ?? [])];
      if (!files.length) return;
      e.preventDefault();
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
      void upload(
        files.map((f, i) =>
          f.name && f.name !== "image.png" ? f : new File([f], `screenshot-${stamp}${i ? `-${i}` : ""}.png`, { type: f.type }),
        ),
      );
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  });

  const list = q.data ?? [];
  return (
    <Card
      icon={Paperclip}
      tone="slate"
      title={<>Allegati {list.length > 0 && <span className="text-body-sm font-normal text-muted">({list.length})</span>}</>}
      actions={
        <Button size="sm" variant="ghost" onClick={() => input.current?.click()} disabled={!online || busy > 0}>
          <Upload size={14} /> {busy ? "Caricamento…" : "Aggiungi"}
        </Button>
      }
    >
      <div
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          void upload([...e.dataTransfer.files]);
        }}
        className={cx(
          "min-h-14 transition-colors",
          over && "bg-primary-container/40 outline-2 -outline-offset-4 outline-primary outline-dashed",
        )}
      >
        <input
          ref={input}
          type="file"
          multiple
          hidden
          onChange={(e) => void upload([...(e.target.files ?? [])]).then(() => (e.target.value = ""))}
        />
        {!online ? (
          <p className="px-4 py-3 text-body-sm text-muted">Gli allegati sono disponibili solo con la connessione al server.</p>
        ) : q.isError ? (
          <p className="px-4 py-3 text-body-sm text-danger">{q.error instanceof Error ? q.error.message : "Allegati non disponibili"}</p>
        ) : list.length === 0 ? (
          <p className="flex items-center gap-2 px-4 py-3 text-body-sm text-muted">
            <Paperclip size={14} /> Trascina qui file e log, oppure incolla uno screenshot con Ctrl+V. Massimo {MAX_MB} MB per file.
          </p>
        ) : (
          <ul className="divide-y divide-line">
            {list.map((a) => (
              <AttachmentRow
                key={a.id}
                a={a}
                canDelete={a.uploaded_by === me.id || me.role !== "member"}
                onDeleted={() => qc.invalidateQueries({ queryKey: key })}
              />
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

function AttachmentRow({ a, canDelete, onDeleted }: { a: Attachment; canDelete: boolean; onDeleted: () => void }) {
  const [thumb, setThumb] = useState<string | null>(null);
  useEffect(() => {
    if (!isImage(a.mime) || a.size > 5 * 1024 * 1024) return;
    let url: string | null = null;
    attachmentUrl(a.id)
      .then((u) => setThumb((url = u)))
      .catch(() => {});
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [a.id, a.mime, a.size]);

  const open = async (download: boolean) => {
    try {
      const url = await attachmentUrl(a.id);
      const link = document.createElement("a");
      link.href = url;
      if (download || !isImage(a.mime)) link.download = a.name;
      else link.target = "_blank";
      link.rel = "noopener";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "error" });
    }
  };

  return (
    <li className="group flex items-center gap-3 px-4 py-2.5">
      <button
        onClick={() => void open(false)}
        className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded border border-line bg-bg"
        aria-label={`Apri ${a.name}`}
      >
        {thumb ? (
          <img src={thumb} alt="" className="h-full w-full object-cover" />
        ) : isImage(a.mime) ? (
          <ImageIcon size={16} className="text-muted" />
        ) : (
          <FileText size={16} className="text-muted" />
        )}
      </button>
      <div className="min-w-0 flex-1">
        <button
          onClick={() => void open(false)}
          className="block max-w-full truncate text-left text-body-md font-medium hover:text-primary"
        >
          {a.name}
        </button>
        <div className="text-label-sm text-muted">
          {fmtSize(a.size)} · {a.uploaded_by_name ?? "—"} · {fmtAgo(a.created_at)}
        </div>
      </div>
      <button
        onClick={() => void open(true)}
        className="rounded p-1.5 text-muted hover:bg-subtle hover:text-fg"
        aria-label={`Scarica ${a.name}`}
      >
        <Download size={15} />
      </button>
      {canDelete && (
        <button
          onClick={async () => {
            if (
              !(await ask({
                title: "Eliminare l'allegato?",
                message: `«${a.name}» verrà cancellato dal server.`,
                confirmLabel: "Elimina",
                danger: true,
              }))
            )
              return;
            try {
              await deleteAttachment(a.id);
              toast("Allegato eliminato");
              onDeleted();
            } catch (e) {
              toast(e instanceof Error ? e.message : String(e), { tone: "error" });
            }
          }}
          className="rounded p-1.5 text-muted hover:bg-danger-bg hover:text-danger sm:opacity-0 sm:group-hover:opacity-100 sm:focus:opacity-100"
          aria-label={`Elimina ${a.name}`}
        >
          <Trash2 size={15} />
        </button>
      )}
    </li>
  );
}
