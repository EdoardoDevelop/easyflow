// Foto allegate nella chat dell'assistente. Si riducono qui (lato lungo 1568 px, la misura che Claude legge senza
// rimpicciolire) e diventano JPEG: una foto del telefono passa da qualche MB a qualche centinaio di KB, e la
// conversazione resta leggera da salvare e sincronizzare. Le schermate PNG piccole restano PNG (testo più nitido).

export interface ChatImage {
  media_type: string;
  /** Contenuto in base64, senza il prefisso `data:`. */
  data: string;
}

export const MAX_IMAGES = 4;
const MAX_SIDE = 1568;
const SMALL_PNG = 600 * 1024;

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ""));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

/** Riduce una foto scelta, scattata o incollata. Errore se non è un'immagine che il browser sa leggere. */
export async function shrinkImage(file: Blob): Promise<ChatImage> {
  if (!file.type.startsWith("image/")) throw new Error("Si possono allegare solo immagini.");
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new Error("Questa immagine non si apre: prova con una foto JPEG o PNG.");
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  if (scale === 1 && file.type === "image/png" && file.size <= SMALL_PNG) {
    bmp.close();
    return { media_type: "image/png", data: await toBase64(file) };
  }
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bmp.width * scale));
  canvas.height = Math.max(1, Math.round(bmp.height * scale));
  const g = canvas.getContext("2d")!;
  // Le trasparenze su bianco (il JPEG non le ha).
  g.fillStyle = "#fff";
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.85));
  if (!blob) throw new Error("Immagine non riuscita.");
  return { media_type: "image/jpeg", data: await toBase64(blob) };
}

export const imageSrc = (i: ChatImage) => `data:${i.media_type};base64,${i.data}`;
