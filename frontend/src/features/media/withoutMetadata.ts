/**
 * #1468 (privacy): a photo's file carries where and with what it was taken (EXIF GPS, camera, XMP, IPTC). Before an
 * upload, JPEG, PNG and WebP go through a canvas, which draws the picture the right way up (the EXIF orientation applied
 * first) and writes a new file with none of that. Then the bytes are checked anyway: whatever a browser's encoder wrote,
 * no metadata segment of JPEG or PNG survives. GIF (animation) and video are left as they are; the server strips too.
 */
const REENCODED = new Set(["image/jpeg", "image/png", "image/webp"]);

export async function withoutMetadata(file: File): Promise<File> {
  if (!REENCODED.has(file.type)) return file;
  const drawn = await redraw(file).catch(() => null);
  // A picture the browser can't decode goes as it is: the server strips it as well (#1468's backend half)
  const blob = drawn ?? file;
  const type = blob.type || file.type;
  const bytes = dropMetadata(await bytesOf(blob), type);
  if (!drawn && bytes.length === file.size) return file;            // nothing to take out
  return new File([bytes], renamed(file.name, type), { type, lastModified: file.lastModified });
}

async function bytesOf(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === "function") return new Uint8Array(await blob.arrayBuffer());
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

/** The picture, drawn upright, in a fresh file of the same type (or PNG where the browser can't write it). */
async function redraw(file: File): Promise<Blob> {
  const image = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("No canvas");
    context.drawImage(image, 0, 0);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, file.type, 0.92));
    if (!blob) throw new Error("Couldn't encode");
    return blob;
  } finally {
    image.close();
  }
}

/** "IMG_1234.webp" stays its name, unless the browser wrote another type (Safari's WebP comes back as PNG). */
function renamed(name: string, type: string): string {
  const ext = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" }[type];
  if (!ext || new RegExp(`\\.${ext === "jpg" ? "jpe?g" : ext}$`, "i").test(name)) return name;
  return `${name.replace(/\.[^.]*$/, "")}.${ext}`;
}

export function dropMetadata(bytes: Uint8Array, type: string): Uint8Array {
  if (type === "image/jpeg") return dropJpegMetadata(bytes);
  if (type === "image/png") return dropPngMetadata(bytes);
  return bytes;
}

/**
 * JPEG: every segment before the image data is kept except APP1 (EXIF and XMP: GPS, camera, time), APP13 (IPTC) and
 * comments. JFIF (APP0), the colour profile (APP2) and Adobe's (APP14) say how to show the picture, so they stay.
 */
function dropJpegMetadata(bytes: Uint8Array): Uint8Array {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return bytes;
  const kept: Uint8Array[] = [bytes.subarray(0, 2)];
  let at = 2;
  while (at + 4 <= bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1]!;
    if (marker === 0xda) break;                                   // start of scan: the image data follows, untouched
    const length = (bytes[at + 2]! << 8) | bytes[at + 3]!;
    const end = at + 2 + length;
    if (end > bytes.length) break;
    if (marker !== 0xe1 && marker !== 0xed && marker !== 0xfe) kept.push(bytes.subarray(at, end));
    at = end;
  }
  kept.push(bytes.subarray(at));
  return concat(kept);
}

/** PNG: drops eXIf (EXIF) and the text chunks (XMP and anything written into tEXt, iTXt, zTXt) and tIME. */
function dropPngMetadata(bytes: Uint8Array): Uint8Array {
  const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (!PNG.every((b, i) => bytes[i] === b)) return bytes;
  const dropped = new Set(["eXIf", "tEXt", "iTXt", "zTXt", "tIME"]);
  const kept: Uint8Array[] = [bytes.subarray(0, 8)];
  let at = 8;
  while (at + 12 <= bytes.length) {
    const length = ((bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!) >>> 0;
    const end = at + 12 + length;
    if (end > bytes.length) { kept.push(bytes.subarray(at)); at = bytes.length; break; }
    const name = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    if (!dropped.has(name)) kept.push(bytes.subarray(at, end));
    at = end;
  }
  if (at < bytes.length) kept.push(bytes.subarray(at));
  return concat(kept);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}
