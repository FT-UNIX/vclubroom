import { cn } from "@/shared/lib/utils";
import { useState } from "react";
import { Button } from "@/shared/ui/button";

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

/**
 * MD-1 (#1678, AO-3, MV-5): alt text when none is given: "Picture from {sender}" (`from`, already isolated:
 * personName), never the file's name ("IMG_20261214_2041"), until pictures have descriptions (#610).
 */
export function altFor(media: MediaItem, from?: string): string {
  const kind = media.kind === "VIDEO" ? "Video" : "Picture";                // #1678: a video says it's one
  return from ? `${kind} from ${from}` : kind;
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
  return <Picture media={media} alt={alt ?? altFor(media)} size={size} className={className} />;
}

/**
 * PD-2: a picture that fails to load says so in its own place, the same size where it's known, with Try again
 * (loading it again, past the browser's cached failure).
 */
function Picture({ media, alt, size, className }: {
  media: MediaItem; alt: string; className?: string;
  size: { width?: number; height?: number; style?: React.CSSProperties };
}) {
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  if (failed) {
    return (
      <div role="group" aria-label={alt} style={size.style ?? { aspectRatio: "4 / 3", width: "min(100%, 20rem)" }}
           className={cn("flex max-h-[28rem] flex-col items-center justify-center gap-2 rounded-lg border bg-muted p-3 text-center text-sm text-muted-foreground", className)}>
        <span>This picture couldn't load.</span>
        <Button type="button" variant="outline" size="sm" onClick={() => { setFailed(false); setAttempt((n) => n + 1); }}>Try again</Button>
      </div>
    );
  }
  const src = attempt && media.url ? `${media.url}${media.url.includes("?") ? "&" : "?"}retry=${attempt}` : media.url;
  return <img src={src} alt={alt} loading="lazy" {...size} onError={() => setFailed(true)}
              className={cn("max-h-[28rem] rounded-lg object-contain", size.width && "h-auto max-w-full", className)} />;
}
