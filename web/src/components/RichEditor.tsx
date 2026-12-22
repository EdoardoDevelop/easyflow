// Editor di testo formattato per le risposte ai ticket e per la firma: grassetto, corsivo, sottolineato, colore,
// dimensione, elenchi, collegamenti e immagini (incollate, trascinate o scelte dal PC). L'html incollato da Word, Outlook
// o pagine web passa da `cleanHtml`, che tiene la formattazione e toglie il resto.

import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type KeyboardEvent } from "react";
import {
  ALargeSmall,
  Bold,
  ImagePlus,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
  Palette,
  RemoveFormatting,
  Underline,
} from "lucide-react";
import { cleanHtml, imageDataUrl, textToHtml } from "../lib/richtext";
import { toast } from "./toast";
import { cx } from "./ui";

export interface RichEditorHandle {
  /** Aggiunge html in fondo (risposte pronte). */
  append: (html: string) => void;
  focus: () => void;
}

const COLORS = ["#000000", "#5f6368", "#c5221f", "#e37400", "#188038", "#1a73e8", "#7b1fa2", "#ffffff"];
const SIZES = [
  ["Piccolo", "2"],
  ["Normale", "3"],
  ["Grande", "5"],
  ["Molto grande", "6"],
] as const;

function exec(cmd: string, value?: string) {
  // Colori e dimensioni come stile css (span style=…) invece di <font>, che le email moderne gestiscono meglio.
  document.execCommand("styleWithCSS", false, "true");
  document.execCommand(cmd, false, value);
}

export const RichEditor = forwardRef<
  RichEditorHandle,
  {
    value: string;
    onChange: (html: string) => void;
    placeholder?: string;
    ariaLabel: string;
    className?: string;
    /** Nota interna: carta gialla invece che bianca. */
    note?: boolean;
    onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void;
  }
>(function RichEditor({ value, onChange, placeholder, ariaLabel, className, note, onKeyDown }, ref) {
  const box = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const saved = useRef<Range | null>(null);
  const [menu, setMenu] = useState<"color" | "size" | "link" | null>(null);
  const [link, setLink] = useState("");

  // Il contenuto si riscrive solo se cambia da fuori (bozza, invio): mentre si scrive resta com'è, cursore compreso.
  useEffect(() => {
    const el = box.current;
    if (el && el.innerHTML !== value) el.innerHTML = value;
  }, [value]);

  const emit = () => onChange(box.current?.innerHTML ?? "");

  const remember = () => {
    const sel = window.getSelection();
    if (sel && sel.rangeCount && box.current?.contains(sel.anchorNode)) saved.current = sel.getRangeAt(0).cloneRange();
  };
  const restore = () => {
    box.current?.focus();
    const sel = window.getSelection();
    if (saved.current && sel) {
      sel.removeAllRanges();
      sel.addRange(saved.current);
    }
  };
  const run = (cmd: string, v?: string) => {
    restore();
    exec(cmd, v);
    setMenu(null);
    emit();
  };
  const insertHtml = (html: string) => {
    restore();
    document.execCommand("insertHTML", false, html);
    emit();
  };

  useImperativeHandle(ref, () => ({
    append: (html) => {
      const el = box.current;
      if (!el) return;
      el.innerHTML = el.innerHTML.trim() ? `${el.innerHTML}<br><br>${html}` : html;
      emit();
    },
    focus: () => box.current?.focus(),
  }));

  const addImages = async (files: File[]) => {
    const imgs = files.filter((f) => f.type.startsWith("image/"));
    for (const f of imgs) {
      const src = await imageDataUrl(f);
      insertHtml(`<img src="${src}" alt="" style="max-width: 100%">`);
    }
    return imgs.length;
  };

  const onPaste = async (e: React.ClipboardEvent<HTMLDivElement>) => {
    const dt = e.clipboardData;
    const html = dt.getData("text/html");
    const files = Array.from(dt.files).filter((f) => f.type.startsWith("image/"));
    if (!html && !files.length) return; // testo semplice: ci pensa il browser
    e.preventDefault();
    remember();
    if (html) {
      const pasted = await Promise.all(files.map((f) => imageDataUrl(f)));
      const clean = cleanHtml(html, pasted);
      insertHtml(clean.html || textToHtml(dt.getData("text/plain")));
      if (clean.lost)
        toast(
          clean.lost === 1
            ? "Un'immagine non si è potuta incollare (era un file del PC): aggiungila con il pulsante immagine"
            : `${clean.lost} immagini non si sono potute incollare (erano file del PC): aggiungile con il pulsante immagine`,
          { tone: "error" },
        );
    } else await addImages(files);
  };

  const tool = (label: string, Icon: typeof Bold, onClick: () => void, active?: boolean) => (
    <button
      type="button"
      title={label}
      aria-label={label}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={cx("rounded p-1.5 text-subtle-fg hover:bg-subtle hover:text-fg", active && "bg-subtle text-fg")}
    >
      <Icon size={15} />
    </button>
  );

  return (
    <div className={cx("overflow-hidden rounded-md border border-line bg-surface focus-within:border-primary", className)}>
      <div
        className="relative flex flex-wrap items-center gap-0.5 border-b border-line px-1 py-0.5"
        role="toolbar"
        aria-label="Formattazione"
      >
        {tool("Grassetto (Ctrl+B)", Bold, () => run("bold"))}
        {tool("Corsivo (Ctrl+I)", Italic, () => run("italic"))}
        {tool("Sottolineato (Ctrl+U)", Underline, () => run("underline"))}
        {tool("Colore", Palette, () => setMenu(menu === "color" ? null : "color"), menu === "color")}
        {tool("Dimensione", ALargeSmall, () => setMenu(menu === "size" ? null : "size"), menu === "size")}
        <span className="mx-1 h-4 w-px bg-line" aria-hidden />
        {tool("Elenco puntato", List, () => run("insertUnorderedList"))}
        {tool("Elenco numerato", ListOrdered, () => run("insertOrderedList"))}
        {tool(
          "Collegamento",
          LinkIcon,
          () => {
            setLink("https://");
            setMenu(menu === "link" ? null : "link");
          },
          menu === "link",
        )}
        {tool("Immagine", ImagePlus, () => fileRef.current?.click())}
        {tool("Togli la formattazione", RemoveFormatting, () => run("removeFormat"))}
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            void addImages(files);
          }}
        />
        {menu === "color" && (
          <div className="absolute top-full left-0 z-20 mt-1 flex gap-1 rounded-md border border-line bg-surface p-2 shadow-md">
            {COLORS.map((c) => (
              <button
                key={c}
                type="button"
                title={c}
                aria-label={`Colore ${c}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => run("foreColor", c)}
                className="size-6 rounded-full border border-line"
                style={{ background: c }}
              />
            ))}
          </div>
        )}
        {menu === "size" && (
          <div className="absolute top-full left-0 z-20 mt-1 flex flex-col rounded-md border border-line bg-surface p-1 shadow-md">
            {SIZES.map(([label, v]) => (
              <button
                key={v}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => run("fontSize", v)}
                className="rounded px-3 py-1 text-left text-body-sm hover:bg-subtle"
              >
                {label}
              </button>
            ))}
          </div>
        )}
        {menu === "link" && (
          <form
            className="absolute top-full left-0 z-20 mt-1 flex gap-1 rounded-md border border-line bg-surface p-2 shadow-md"
            onSubmit={(e) => {
              e.preventDefault();
              const url = link.trim();
              if (/^(https?:\/\/|mailto:)\S+$/i.test(url) && url !== "https://") {
                const sel = saved.current;
                if (sel && !sel.collapsed) run("createLink", url);
                else {
                  setMenu(null);
                  const safe = url.replace(/"/g, "%22");
                  insertHtml(`<a href="${safe}" target="_blank">${textToHtml(url)}</a>`);
                }
              } else toast("Scrivi un indirizzo che inizia con https:// o mailto:", { tone: "error" });
            }}
          >
            <input
              className="input-sm w-64"
              autoFocus
              aria-label="Indirizzo del collegamento"
              value={link}
              onChange={(e) => setLink(e.target.value)}
            />
            <button type="submit" className="rounded bg-primary px-2 text-body-sm text-white">
              OK
            </button>
          </form>
        )}
      </div>
      <div
        ref={box}
        role="textbox"
        aria-multiline="true"
        aria-label={ariaLabel}
        contentEditable
        suppressContentEditableWarning
        data-placeholder={placeholder}
        data-tone={note ? "note" : undefined}
        className="rich-editor min-h-32 px-3 py-2 text-body-md outline-none"
        onInput={emit}
        onBlur={remember}
        onKeyUp={remember}
        onMouseUp={remember}
        onKeyDown={onKeyDown}
        onPaste={(e) => void onPaste(e)}
        onDrop={(e) => {
          const files = Array.from(e.dataTransfer.files);
          if (files.some((f) => f.type.startsWith("image/"))) {
            e.preventDefault();
            remember();
            void addImages(files);
          }
        }}
      />
    </div>
  );
});
