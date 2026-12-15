import { isolate } from "@/shared/lib/bidi";
/**
 * E39-S01: emoji images are prepared in the browser (the server doesn't process images). Still images are cropped to a
 * centred square and scaled down to at most 128 px. Animated ones are kept as uploaded (at most 256 KB and 512 by 512
 * px), plus a still 128 px first frame (a poster) for reduced motion.
 */
export const EMOJI_TYPES = ["image/png", "image/gif", "image/webp"];
export const MAX_EMOJI_BYTES = 256 * 1024;
export const MAX_ANIMATED_SIDE = 512;
export const EMOJI_SIDE = 128;

/** Whether the bytes are an animated GIF (more than one frame), animated WebP (ANIM chunk) or APNG (acTL chunk). */
export function isAnimated(bytes: Uint8Array, type: string): boolean {
  const ascii = (at: number, text: string) => [...text].every((c, i) => bytes[at + i] === c.charCodeAt(0));
  if (type === "image/gif") {
    let frames = 0;
    for (let i = 0; i < bytes.length - 2; i++) {
      if (bytes[i] === 0x21 && bytes[i + 1] === 0xf9 && bytes[i + 2] === 0x04 && ++frames > 1) return true;   // graphic control blocks
    }
    return false;
  }
  if (type === "image/webp") {
    for (let i = 12; i <= Math.min(bytes.length - 4, 4096); i++) if (ascii(i, "ANIM")) return true;
    return false;
  }
  if (type === "image/png") {
    for (let i = 8; i <= bytes.length - 4; i++) {
      if (ascii(i, "acTL")) return true;
      if (ascii(i, "IDAT")) return false;                                                // acTL comes before the image data
    }
  }
  return false;
}

export type PreparedEmoji = { file: File; poster?: File; animated: boolean; previewUrl: string };

/** A problem with the file, in words for people, or null. */
export function problemWith(file: File): string | null {
  // IV14-3 (PT-32): name the file
  if (!EMOJI_TYPES.includes(file.type)) return `${isolate(file.name)} can't be an emoji. Use PNG, GIF or WebP.`;
  if (file.size > MAX_EMOJI_BYTES) return `${isolate(file.name)} is too big. Emoji can be up to 256 KB.`;
  return null;
}

function load(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("This image couldn't be read."));
    img.src = URL.createObjectURL(file);
  });
}

/** The image as a centred square, at most 128 px, as PNG (drawing an animated image keeps its first frame). */
async function square(img: HTMLImageElement, name: string): Promise<File> {
  const side = Math.min(img.naturalWidth, img.naturalHeight);
  const out = Math.min(side, EMOJI_SIDE);
  const canvas = document.createElement("canvas");
  canvas.width = out;
  canvas.height = out;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser can't prepare images.");
  ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, out, out);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("This image couldn't be prepared.");
  return new File([blob], name.replace(/\.[^.]+$/, "") + ".png", { type: "image/png" });
}

export async function prepareEmoji(file: File): Promise<PreparedEmoji> {
  const problem = problemWith(file);
  if (problem) throw new Error(problem);
  const animated = isAnimated(new Uint8Array(await file.arrayBuffer()), file.type);
  const img = await load(file);
  if (animated) {
    if (img.naturalWidth > MAX_ANIMATED_SIDE || img.naturalHeight > MAX_ANIMATED_SIDE) {
      throw new Error("Animated emoji can be up to 512 by 512 pixels.");
    }
    return { file, poster: await square(img, file.name + "-poster"), animated: true, previewUrl: img.src };
  }
  const still = await square(img, file.name);
  return { file: still, animated: false, previewUrl: URL.createObjectURL(still) };
}

/** What people type after the colons: lower case, a to z, 0 to 9 and _, from the file name as a start. */
export function nameFrom(fileName: string): string {
  return fileName.replace(/\.[^.]+$/, "").toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 32);
}

export const NAME_RULE = /^[a-z0-9_]{2,32}$/;

/** What the name field keeps while typing: capitals become lower case, spaces and hyphens become _, the rest goes. */
export function typedName(text: string): string {
  return text.toLowerCase().replace(/[\s-]/g, "_").replace(/[^a-z0-9_]/g, "").slice(0, 32);
}
