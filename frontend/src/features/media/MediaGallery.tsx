import { PlayIcon } from "lucide-react";
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { lazyDialog } from "@/shared/ui/lazyDialog";
import { cn } from "@/shared/lib/utils";
import { markdownImages } from "@/shared/ui/Markdown";
import { altFor, type MediaItem, MediaView } from "./MediaView";

/** The viewer loads on the first click only (the first-visit size budget). */
type ViewerProps = { items: ViewerItem[]; index: number; onIndex: (index: number) => void; onClose: () => void };
// LZ-5 (#1697): through lazyDialog, so a viewer that doesn't load never takes the page down (the update bar after a
// deploy, else a toast)
const Viewer = lazyDialog<ViewerProps & { open: boolean }>(() => import("./MediaViewer").then((m) =>
  function ViewerWhenOpen({ open, ...props }: ViewerProps & { open: boolean }) {
    return open ? <m.default {...props} /> : null;
  }));

/** What a viewer session steps through: the pictures and videos of one post or message (MV-4). */
export type ViewerItem = MediaItem & { alt: string };

const visual = (m: MediaItem) => m.kind !== "AUDIO";
export const toViewerItem = (m: MediaItem): ViewerItem => ({ ...m, alt: altFor(m) });

/**
 * One viewer for one post or message (MV-2, MV-4): `open(i)` shows item i; `element` is the viewer to render. When the
 * post goes away while it's open (deleted), it closes with a toast. Closing returns focus to the tile it opened from.
 */
export function useMediaViewer(items: ViewerItem[]) {
  const [index, setIndex] = useState<number | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  // MV-3: Back closes the viewer instead of leaving the page. Opening adds a history entry (same address, the router's
  // own state kept) and closing takes it away again; the Back button or gesture lands here as a popstate.
  const pushed = useRef(false);
  const finish = useCallback(() => {
    pushed.current = false;
    setIndex(null);
    // back to the tile it opened from (MV-2), after the dialog has gone
    requestAnimationFrame(() => opener.current?.focus());
  }, []);
  const open = useCallback((i: number) => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setIndex(i);
    if (!pushed.current) {
      window.history.pushState({ ...window.history.state, mediaViewer: true }, "");
      pushed.current = true;
    }
  }, []);
  const close = useCallback(() => {
    if (pushed.current && window.history.state?.mediaViewer) window.history.back();   // finishes on popstate
    else finish();
  }, [finish]);
  const showing = index !== null;
  useEffect(() => {
    if (!showing) return;
    window.addEventListener("popstate", finish);
    return () => window.removeEventListener("popstate", finish);
  }, [showing, finish]);
  // MV-4: the post was deleted while the viewer was open. Its card drops the gallery, so this unmounts on the same
  // page; leaving the page (another path) closes it quietly.
  const openAt = useRef<string | null>(null);
  useEffect(() => { openAt.current = index !== null ? window.location.pathname : null; }, [index]);
  useEffect(() => () => {
    if (openAt.current === null || openAt.current !== window.location.pathname) return;
    toast("This post was deleted.");
    if (pushed.current && window.history.state?.mediaViewer) window.history.back();   // its history entry goes too
  }, []);
  const element = items.length > 0
    ? <Viewer.Dialog open={index !== null} items={items} index={Math.min(index ?? 0, items.length - 1)} onIndex={setIndex} onClose={close} />
    : null;
  return { open, close, element, isOpen: index !== null };
}

type Layout = { cols: string; aspect: number; tiles: number };
/** MV-1: by count, so a post never grows taller than one picture's worth. */
function layoutFor(n: number): Layout {
  if (n === 2) return { cols: "grid-cols-2 grid-rows-1", aspect: 2, tiles: 2 };
  if (n === 3) return { cols: "grid-cols-2 grid-rows-2 [&>*:first-child]:row-span-2", aspect: 4 / 3, tiles: 3 };
  return { cols: "grid-cols-2 grid-rows-2", aspect: 1, tiles: 4 };
}

/**
 * The media of one post or message (MV-1): pictures and videos as a gallery whose layout depends on the count (1 at its
 * own shape; 2 side by side; 3 one big and two stacked; 4 or more in 2 × 2 with "+N" on the 4th), audio as players under
 * it. Every tile opens the viewer at itself. `compact` is for chat: 20rem high and 400 px wide at most. `extra` are
 * pictures from the body (Markdown) that join the viewer after these.
 */
export function MediaGallery({ media, compact = false, extra = [], viewer: shared, className }: {
  media: MediaItem[]; compact?: boolean; extra?: ViewerItem[];
  /** A viewer made by the caller with useMediaViewer, when the body's pictures share it. */
  viewer?: ReturnType<typeof useMediaViewer>;
  className?: string;
}) {
  const shown = media.filter(visual);
  const audio = media.filter((m) => !visual(m));
  const own = useMediaViewer(shared ? [] : [...shown.map(toViewerItem), ...extra]);
  const viewer = shared ?? own;
  const maxH = compact ? 20 : 28;                                             // rem
  return (
    <div className={cn("space-y-2", className)}>
      {shown.length === 1 && <Single item={shown[0]!} maxH={maxH} compact={compact} onOpen={() => viewer.open(0)} />}
      {shown.length > 1 && (() => {
        const layout = layoutFor(shown.length);
        const more = shown.length - layout.tiles;
        // as wide as fits the height cap at this shape, and 400 px in chat
        const width = compact ? `min(100%, 400px, ${maxH * layout.aspect}rem)` : `min(100%, ${maxH * layout.aspect}rem)`;
        return (
          <div role="group" aria-label={`${shown.length} attachments`} style={{ aspectRatio: layout.aspect, width }}
               className={cn("grid gap-1 overflow-hidden rounded-lg", layout.cols)}>
            {shown.slice(0, layout.tiles).map((m, i) => (
              <Tile key={m.id ?? m.url ?? i} item={m} index={i} count={shown.length} onOpen={() => viewer.open(i)}
                    more={i === layout.tiles - 1 && more > 0 ? more : 0} />
            ))}
          </div>
        );
      })()}
      {audio.map((m, i) => <MediaView key={m.id ?? m.url ?? i} media={m} />)}
      {!shared && own.element}
    </div>
  );
}

function label(item: MediaItem, index: number, count: number) {
  return `Open ${item.kind === "VIDEO" ? "video" : "picture"} ${index + 1} of ${count}: ${altFor(item)}`;
}

const tileButton = "relative block size-full cursor-zoom-in overflow-hidden bg-muted outline-hidden focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring focus-visible:ring-inset";

/** One tile of a gallery: cropped to fill (the viewer shows it whole), a play badge on videos, "+N" on the last. */
function Tile({ item, index, count, more, onOpen }: { item: MediaItem; index: number; count: number; more: number; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} aria-label={more > 0 ? `Open picture ${index + 1} of ${count}, ${more} more` : label(item, index, count)} className={tileButton}>
      <Visual item={item} className="size-full object-cover" />
      {more > 0 && (
        <span aria-hidden="true" className="absolute inset-0 flex items-center justify-center bg-[rgb(5_6_14/0.6)] text-[1.75rem] font-bold text-white">+{more}</span>
      )}
    </button>
  );
}

/** A lone picture at its own shape, never upscaled: a square until it has loaded when the size isn't known (MV-6). */
function Single({ item, maxH, compact, onOpen }: { item: MediaItem; maxH: number; compact: boolean; onOpen: () => void }) {
  const known = item.width && item.height ? { w: item.width, h: item.height } : null;
  const [size, setSize] = useState(known);
  const ratio = size ? size.w / size.h : 1;
  const style: CSSProperties = {
    aspectRatio: ratio,
    width: `min(100%, ${maxH * ratio}rem${size ? `, ${size.w}px` : ""}${compact ? ", 400px" : ""})`,
  };
  return (
    <button type="button" onClick={onOpen} aria-label={label(item, 0, 1)} style={style} className={cn(tileButton, "rounded-lg")}>
      <Visual item={item} className="size-full object-contain" onSize={(w, h) => { if (!known) setSize({ w, h }); }} />
    </button>
  );
}

/** The picture, or a video's first frame with a play badge and its length once known. */
function Visual({ item, className, onSize }: { item: MediaItem; className?: string; onSize?: (w: number, h: number) => void }) {
  const [duration, setDuration] = useState<number | null>(null);
  if (item.kind === "VIDEO") {
    return (
      <>
        <video src={item.url} preload="metadata" muted playsInline aria-hidden="true" tabIndex={-1} className={cn("pointer-events-none", className)}
               onLoadedMetadata={(e) => { setDuration(e.currentTarget.duration); onSize?.(e.currentTarget.videoWidth, e.currentTarget.videoHeight); }} />
        <span aria-hidden="true" className="absolute inset-0 flex items-center justify-center">
          <span className="flex size-12 items-center justify-center rounded-full bg-[rgb(5_6_14/0.6)] text-white"><PlayIcon className="ml-0.5 size-6 fill-current" /></span>
        </span>
        {duration != null && Number.isFinite(duration) && (
          <span aria-hidden="true" className="absolute right-1.5 bottom-1.5 rounded bg-[rgb(5_6_14/0.7)] px-1.5 font-mono text-xs text-white">{clock(duration)}</span>
        )}
      </>
    );
  }
  return <img src={item.url} alt="" loading="lazy" draggable={false} className={className}
              onLoad={(e) => onSize?.(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)} />;
}

/** "0:42", "12:05". */
export function clock(seconds: number) {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * A post's one viewer session (MV-4): its attached pictures and videos, then the pictures in its Markdown body, in
 * order. Pass `viewer` to MediaGallery and `onImage` to Markdown, and render `viewer.element` once.
 */
export function usePostViewer(media: MediaItem[] | undefined, body: string | undefined, gone = false) {
  const items = useMemo(() => [
    ...(media ?? []).filter(visual).map(toViewerItem),
    ...markdownImages(body).map((image): ViewerItem => ({ kind: "IMAGE", url: image.src, alt: image.alt || "Picture in the post" })),
  ], [media, body]);
  const viewer = useMediaViewer(items);
  const attached = (media ?? []).filter(visual).length;
  const onImage = useCallback((src: string) => {
    const at = items.findIndex((item, i) => i >= attached && item.url === src);
    if (at >= 0) viewer.open(at);
  }, [items, attached, viewer]);
  // deleted while open, with its card still there ("This post was deleted."): close and say so (MV-4)
  const { isOpen, close } = viewer;
  useEffect(() => {
    if (gone && isOpen) {
      close();
      toast("This post was deleted.");
    }
  }, [gone, isOpen, close]);
  return { viewer, onImage };
}
