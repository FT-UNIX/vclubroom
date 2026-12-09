import { cn } from "@/shared/lib/utils";

/** What the backend's MediaView carries (posts, chat messages, avatars…). */
export interface MediaItem {
  id?: string;
  kind?: "IMAGE" | "VIDEO" | "AUDIO";
  url?: string;
  contentType?: string;
  name?: string;
  /** In pixels, for pictures and videos (E62-S03, MV-6): reserves the space before loading. Older media has none. */
  width?: number | null;
  height?: number | null;
}

/** Alt text when none is given: the file's name without its extension, never empty (E38-S02 review). */
export function altFor(media: MediaItem): string {
  const base = media.name?.replace(/\.[^./]+$/, "").trim();
  return base || "Attached picture";
}

/**
 * The right player for the kind: video and audio stream from storage with range requests (seeking works). A picture or
 * video whose size is known reserves its shape before it loads, so the page doesn't jump (E62-S11, MV-6).
 */
export function MediaView({ media, alt, className }: { media: MediaItem; alt?: string; className?: string }) {
  const { width: w, height: h } = media;
  // As wide as the shape allows at the 28rem cap, never wider than the file or the column (the gallery's Single does
  // the same): a tall picture's box hugs it instead of spanning the column with empty space beside it
  const size = w && h
    ? { width: w, height: h, style: { aspectRatio: `${w} / ${h}`, width: `min(100%, ${w}px, calc(28rem * ${w} / ${h}))` } }
    : {};
  if (media.kind === "VIDEO") {
    return <video controls preload="metadata" src={media.url} {...size} className={cn("max-h-[28rem] w-full rounded-lg bg-black", size.width && "h-auto object-contain", className)} />;
  }
  if (media.kind === "AUDIO") {
    return <audio controls preload="metadata" src={media.url} className={cn("w-full", className)} />;
  }
  return <img src={media.url} alt={alt ?? altFor(media)} loading="lazy" {...size}
              className={cn("max-h-[28rem] rounded-lg object-contain", size.width && "h-auto max-w-full", className)} />;
}
