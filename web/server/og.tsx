import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { ImageResponse } from "next/og";

/*
 * Share preview images (E43-S04, release-1-5-gaps.md NX-4), 1200 × 630 in the site's design: the night background,
 * names in Jersey 10 (the display font), the duck. Read from files the standalone output carries (next.config.ts,
 * outputFileTracingIncludes): the server runs from web/, the repository's node_modules is one folder up.
 */
export const OG_SIZE = { width: 1200, height: 630 };
export const OG_TYPE = "image/png";

const NIGHT = "#0f1222";          // theme.css, dark --background
const CARD = "#171b30";           // dark --card
const INK = "#e6e8f2";            // dark --foreground
const MUTED = "#959bb8";          // dark --muted-foreground
const DUCK = "#ffd23f";           // --duck

export const FONT_FILE = "../node_modules/@fontsource/jersey-10/files/jersey-10-latin-400-normal.woff";
/** Figtree, the body font, for the club's category line: the static woff, the renderer can't read the variable woff2. */
export const BODY_FONT_FILE = "../node_modules/@fontsource/figtree/files/figtree-latin-400-normal.woff";
const LOGO_FILE = "public/logo.svg";

async function assets() {
  const [display, body, logo] = await Promise.all([
    readFile(path.join(process.cwd(), FONT_FILE)),
    readFile(path.join(process.cwd(), BODY_FONT_FILE)),
    readFile(path.join(process.cwd(), LOGO_FILE)),
  ]);
  return { fonts: { display, body }, duck: `data:image/svg+xml;base64,${logo.toString("base64")}` };
}

type Fonts = Awaited<ReturnType<typeof assets>>["fonts"];

function render(element: React.ReactElement, fonts: Fonts) {
  return new ImageResponse(element, {
    ...OG_SIZE,
    // #1467: an hour, as the share card: a renamed club, or one no longer public, doesn't linger in caches
    headers: { "Cache-Control": "public, max-age=3600" },
    fonts: [
      { name: "Jersey 10", data: fonts.display, weight: 400, style: "normal" },
      { name: "Figtree", data: fonts.body, weight: 400, style: "normal" },
    ],
  });
}

/** The duck and "Clubroom" in Jersey 10: the wordmark of the top bar. */
function Wordmark({ duck, size }: { duck: string; size: number }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: size * 0.35 }}>
      <img src={duck} width={size} height={size} alt="" />
      <span style={{ fontSize: size, lineHeight: 1, color: INK }}>Clubroom</span>
    </div>
  );
}

/** #1128: the design lead's share card (public/share-card.png, 1200 × 630), the site's preview image. */
export const SHARE_CARD = "/share-card.png";

/** The share card's bytes, for an image route that has nothing of its own to show (a club that isn't there). */
export async function shareCard(): Promise<Response> {
  const png = await readFile(path.join(process.cwd(), "public/share-card.png"));
  return new Response(new Uint8Array(png), { headers: { "Content-Type": OG_TYPE, "Cache-Control": "public, max-age=3600" } });
}

/**
 * A club's preview: its picture (the duck when it has none), its name, a muted line under it ("Tech · 12 members"),
 * and the wordmark. The name gets 2 lines and an ellipsis: an image can't wrap further or scroll.
 */
export async function clubImage(name: string, picture: string | null, details: string | null): Promise<ImageResponse> {
  const { fonts, duck } = await assets();
  const size = name.length > 28 ? 76 : name.length > 16 ? 96 : 120;
  return render(
    <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", padding: 72, background: NIGHT, fontFamily: "Jersey 10" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 56 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 260, height: 260, flexShrink: 0, borderRadius: 58, background: CARD, overflow: "hidden" }}>
          <img src={picture ?? duck} width={picture ? 260 : 170} height={picture ? 260 : 170} alt="" style={{ objectFit: "cover" }} />
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 24, maxWidth: 740 }}>
          <div style={{ display: "block", fontSize: size, lineHeight: 1.05, color: INK, lineClamp: 2 }}>{name}</div>
          {details && <div style={{ display: "flex", fontFamily: "Figtree", fontSize: 40, color: MUTED }}>{details}</div>}
        </div>
      </div>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <Wordmark duck={duck} size={56} />
        <div style={{ width: 120, height: 8, background: DUCK }} />
      </div>
    </div>,
    fonts,
  );
}

const PICTURE_TYPES = new Set(["image/png", "image/jpeg"]);   // what the image renderer can draw
const PICTURE_MAX = 2_000_000;

/**
 * A club's picture as a data URL, or null for the duck: only this site's own media (a path, through the proxy), PNG or
 * JPEG, under 2 MB, within 3 s. Anything else (another host, WebP, an error) gets the duck rather than failing.
 */
/** A response's body, or null once it passes `max` bytes (the rest isn't read). */
async function readAtMost(response: Response, max: number): Promise<Buffer | null> {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    size += value.byteLength;
    if (size > max) { void reader.cancel(); return null; }
    chunks.push(value);
  }
}

export async function pictureData(url: string | null | undefined): Promise<string | null> {
  if (!url || !url.startsWith("/") || url.startsWith("//")) return null;
  try {
    const response = await fetch((process.env.API_ORIGIN ?? "http://localhost:8080") + url, { signal: AbortSignal.timeout(3000) });
    const type = response.headers.get("content-type")?.split(";")[0]?.trim() ?? "";
    if (!response.ok || !PICTURE_TYPES.has(type)) return null;
    // #1453 (nit): a picture that says it's too big isn't read at all, and one that doesn't say stops at the limit
    if (Number(response.headers.get("content-length") ?? 0) > PICTURE_MAX) { void response.body?.cancel(); return null; }
    const bytes = await readAtMost(response, PICTURE_MAX);
    if (!bytes) return null;
    return `data:${type};base64,${bytes.toString("base64")}`;
  } catch {
    return null;
  }
}
