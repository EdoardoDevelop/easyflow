// Testo formattato delle risposte ai ticket e delle firme: pulizia dell'html incollato (Word, Outlook, pagine web),
// immagini incorporate e conversioni testo ⇄ html. Zammad ripulisce di nuovo l'html quando lo riceve e trasforma le
// immagini data:image/png|jpeg in immagini nel corpo dell'email: per questo le altre si convertono in png.

/** Elementi tolti con tutto il contenuto. */
const DROP = new Set([
  "script",
  "style",
  "meta",
  "link",
  "title",
  "head",
  "xml",
  "iframe",
  "object",
  "embed",
  "form",
  "input",
  "button",
  "select",
  "textarea",
  "svg",
  "math",
  "template",
  "noscript",
]);

/** Elementi che restano (gli altri si sciolgono: resta il loro contenuto). */
const KEEP = new Set([
  "p",
  "div",
  "span",
  "br",
  "b",
  "strong",
  "i",
  "em",
  "u",
  "s",
  "strike",
  "sub",
  "sup",
  "font",
  "a",
  "img",
  "ul",
  "ol",
  "li",
  "blockquote",
  "pre",
  "code",
  "hr",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "td",
  "th",
  "col",
  "colgroup",
  "small",
  "big",
  "center",
]);

const ATTRS = new Set([
  "href",
  "src",
  "alt",
  "title",
  "width",
  "height",
  "colspan",
  "rowspan",
  "align",
  "valign",
  "border",
  "cellpadding",
  "cellspacing",
  "bgcolor",
  "color",
  "face",
  "size",
  "style",
  "target",
]);

/** Proprietà css che hanno senso in un'email (le altre, comprese quelle mso- di Outlook, si tolgono). */
const CSS = new Set([
  "color",
  "background-color",
  "background",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "text-decoration",
  "text-align",
  "line-height",
  "margin",
  "margin-top",
  "margin-bottom",
  "margin-left",
  "margin-right",
  "padding",
  "padding-top",
  "padding-bottom",
  "padding-left",
  "padding-right",
  "border",
  "border-top",
  "border-bottom",
  "border-left",
  "border-right",
  "border-collapse",
  "width",
  "height",
  "max-width",
  "vertical-align",
  "white-space",
]);

function cleanStyle(style: string): string {
  return style
    .split(";")
    .map((d) => d.trim())
    .filter((d) => {
      const [k, ...v] = d.split(":");
      const name = (k ?? "").trim().toLowerCase();
      const value = v.join(":").trim().toLowerCase();
      return CSS.has(name) && value && !value.includes("expression(") && !value.includes("url(") && !value.includes("javascript:");
    })
    .join("; ");
}

function safeUrl(url: string, img: boolean): boolean {
  const u = url.trim().toLowerCase();
  if (img) return /^data:image\/(png|jpe?g|gif|webp|bmp);base64,/.test(u) || u.startsWith("https://") || u.startsWith("http://");
  return u.startsWith("https://") || u.startsWith("http://") || u.startsWith("mailto:") || u.startsWith("tel:");
}

/**
 * Html ripulito, pronto per l'editor e per Zammad. `pasted`: immagini (data url) arrivate con lo stesso incolla; prendono
 * il posto, in ordine, delle immagini che puntano a file del PC (Outlook incolla il logo come file:///…).
 * Restituisce anche quante immagini locali non è stato possibile tenere.
 */
export function cleanHtml(html: string, pasted: string[] = []): { html: string; lost: number } {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const queue = [...pasted];
  let lost = 0;
  const walk = (el: Element) => {
    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === Node.COMMENT_NODE) {
        child.remove();
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const c = child as Element;
      const tag = c.tagName.toLowerCase();
      if (DROP.has(tag)) {
        c.remove();
        continue;
      }
      walk(c);
      if (!KEEP.has(tag)) {
        // o:p, v:shape e simili di Word/Outlook, e qualunque altro elemento: resta solo il contenuto.
        c.replaceWith(...Array.from(c.childNodes));
        continue;
      }
      for (const a of Array.from(c.attributes)) {
        const name = a.name.toLowerCase();
        if (!ATTRS.has(name)) c.removeAttribute(a.name);
        else if (name === "style") {
          const st = cleanStyle(a.value);
          if (st) c.setAttribute("style", st);
          else c.removeAttribute("style");
        }
      }
      if (tag === "a") {
        const href = c.getAttribute("href") ?? "";
        if (href && !safeUrl(href, false)) c.removeAttribute("href");
        if (c.getAttribute("href")) {
          c.setAttribute("target", "_blank");
        }
      } else c.removeAttribute("target");
      if (tag === "img") {
        const src = c.getAttribute("src") ?? "";
        if (!safeUrl(src, true)) {
          const next = queue.shift();
          if (next) c.setAttribute("src", next);
          else {
            lost++;
            c.remove();
          }
        }
      }
    }
  };
  walk(doc.body);
  return { html: doc.body.innerHTML.trim(), lost };
}

/** Il testo semplice di un html: a capo per paragrafi, righe ed elenchi. */
export function htmlToText(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const out: string[] = [];
  const block = new Set(["p", "div", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "table", "ul", "ol"]);
  const walk = (n: Node) => {
    if (n.nodeType === Node.TEXT_NODE) {
      out.push((n.textContent ?? "").replace(/\s+/g, " "));
      return;
    }
    if (n.nodeType !== Node.ELEMENT_NODE) return;
    const tag = (n as Element).tagName.toLowerCase();
    if (tag === "br") {
      out.push("\n");
      return;
    }
    if (tag === "li") out.push("\n• ");
    else if (block.has(tag)) out.push("\n");
    n.childNodes.forEach(walk);
    if (block.has(tag) && tag !== "li") out.push("\n");
  };
  doc.body.childNodes.forEach(walk);
  return out
    .join("")
    .split("\n")
    .map((l) => l.trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Html di un testo semplice: caratteri speciali protetti e a capo come <br>. */
export function textToHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r\n/g, "\n").replace(/\n/g, "<br>");
}

/** Vuoto per chi legge: niente testo e niente immagini. */
export function isEmptyHtml(html: string): boolean {
  return !/<img\b/i.test(html) && !htmlToText(html).trim();
}

/** Lettura di un file come data url. */
function readDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error ?? new Error("File non leggibile"));
    r.readAsDataURL(file);
  });
}

/**
 * Un'immagine come data url che Zammad sa mettere nell'email: png e jpeg restano come sono (se non enormi), le altre
 * (gif, webp, bmp…) e quelle più larghe di `max` pixel si ridisegnano in png.
 */
export async function imageDataUrl(file: Blob, max = 1600): Promise<string> {
  const url = await readDataUrl(file);
  const ok = /^data:image\/(png|jpe?g);/i.test(url);
  if (ok && file.size < 1024 * 1024) return url;
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return url;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    // Le foto grandi in jpeg (più leggere), il resto in png (trasparenze dei loghi).
    return file.type === "image/jpeg" ? canvas.toDataURL("image/jpeg", 0.85) : canvas.toDataURL("image/png");
  } catch {
    return url;
  }
}
