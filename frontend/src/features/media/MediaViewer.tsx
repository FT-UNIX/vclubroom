import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { ChevronLeftIcon, ChevronRightIcon, DownloadIcon, ExternalLinkIcon, XIcon } from "lucide-react";
import { type KeyboardEvent, type MouseEvent, type PointerEvent, useEffect, useRef, useState } from "react";
import { cn } from "@/shared/lib/utils";
import type { ViewerItem } from "./MediaGallery";

const barButton = "inline-flex size-11 items-center justify-center rounded-full text-white/90 outline-none hover:bg-white/10 focus-visible:ring-3 focus-visible:ring-white/60";
/** A chip that stays findable over a dark picture or the dark backdrop, in both themes. */
const arrowButton = "absolute top-1/2 inline-flex size-11 -translate-y-1/2 items-center justify-center rounded-full border border-white/12 bg-[rgb(23_27_48/0.75)] text-white outline-none hover:bg-[rgb(23_27_48/0.9)] focus-visible:ring-3 focus-visible:ring-white/60 pointer-coarse:hidden";

/**
 * The picture viewer (E62-S01, MV-2 and MV-5): full screen over a dark backdrop, the picture as large as fits (never
 * past twice its size), "2 / 4", Open original, Download and Close on top, Previous and Next at the edges (no wrap),
 * thumbnails below. Left/Right step, Home/End jump, Esc closes; clicking the backdrop closes, the wheel doesn't step.
 * Clicking a picture bigger than the screen toggles fit and actual size; drag pans; Ctrl or Cmd + wheel zooms too.
 * Loaded only when first opened.
 */
export default function MediaViewer({ items, index, onIndex, onClose }: {
  items: ViewerItem[]; index: number; onIndex: (i: number) => void; onClose: () => void;
}) {
  const item = items[index]!;
  const count = items.length;
  const closeRef = useRef<HTMLButtonElement>(null);
  const step = (to: number) => { if (to >= 0 && to < count) onIndex(to); };
  const onKeyDown = (e: KeyboardEvent) => {
    const to = e.key === "ArrowLeft" ? index - 1 : e.key === "ArrowRight" ? index + 1 : e.key === "Home" ? 0 : e.key === "End" ? count - 1 : null;
    if (to === null) return;
    e.preventDefault();
    step(to);
  };
  return (
    <DialogPrimitive.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogPrimitive.Portal>
        {/* phones: solid, so the counter never sits over the page (it showed through at 8% in light) */}
        <DialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-[rgb(5_6_14/0.92)] max-sm:bg-[rgb(5_6_14)]" />
        <DialogPrimitive.Popup data-media-viewer aria-label="Picture viewer" initialFocus={closeRef} finalFocus={false} onKeyDown={onKeyDown}
                               className="fixed inset-0 z-50 flex flex-col text-white outline-none">
          <div className="flex shrink-0 items-center justify-between gap-2 px-3 py-2">
            <span aria-hidden="true" className="font-mono text-sm tabular-nums">{index + 1} / {count}</span>
            <span aria-live="polite" className="sr-only">Picture {index + 1} of {count}</span>
            <span className="flex items-center gap-1">
              <a href={item.url} target="_blank" rel="noopener noreferrer" className={barButton} aria-label="Open original" title="Open original">
                <ExternalLinkIcon aria-hidden="true" className="size-5" />
              </a>
              <a href={item.url} download={item.name ?? ""} className={barButton} aria-label="Download" title="Download">
                <DownloadIcon aria-hidden="true" className="size-5" />
              </a>
              <DialogPrimitive.Close ref={closeRef} className={barButton} aria-label="Close" title="Close (Esc)">
                <XIcon aria-hidden="true" className="size-6" />
              </DialogPrimitive.Close>
            </span>
          </div>
          <div className="relative flex min-h-0 flex-1 items-center justify-center">
            <Stage key={index} item={item} onBackdrop={onClose} />
            {index > 0 && (
              <button type="button" onClick={() => step(index - 1)} aria-label="Previous picture" title="Previous picture (←)"
                      className={cn(arrowButton, "left-3")}>
                <ChevronLeftIcon aria-hidden="true" className="size-7" />
              </button>
            )}
            {index < count - 1 && (
              <button type="button" onClick={() => step(index + 1)} aria-label="Next picture" title="Next picture (→)"
                      className={cn(arrowButton, "right-3")}>
                <ChevronRightIcon aria-hidden="true" className="size-7" />
              </button>
            )}
          </div>
          <p className="shrink-0 truncate px-4 pt-1 text-center text-sm text-white/60">{item.alt}</p>
          {count > 1 && (
            <div role="group" aria-label="All pictures" className="flex shrink-0 justify-center gap-2 overflow-x-auto px-4 py-3 max-sm:hidden">
              {items.map((m, i) => (
                <button key={m.id ?? m.url ?? i} type="button" onClick={() => onIndex(i)} aria-label={`Picture ${i + 1}: ${m.alt}`} aria-current={i === index || undefined}
                        className={cn("size-14 shrink-0 overflow-hidden rounded-md outline-none focus-visible:ring-3 focus-visible:ring-white/60",
                                      i === index ? "ring-2 ring-duck" : "opacity-60 hover:opacity-100")}>
                  {m.kind === "VIDEO"
                    ? <video src={m.url} preload="metadata" muted aria-hidden="true" tabIndex={-1} className="pointer-events-none size-full object-cover" />
                    : <img src={m.url} alt="" draggable={false} className="size-full object-cover" />}
                </button>
              ))}
            </div>
          )}
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/** One picture or video, fitted; a picture bigger than the screen zooms to actual size on click and pans by dragging. */
function Stage({ item, onBackdrop }: { item: ViewerItem; onBackdrop: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const img = useRef<HTMLImageElement>(null);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(item.width && item.height ? { w: item.width, h: item.height } : null);
  const [zoomed, setZoomed] = useState(false);
  const [broken, setBroken] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const drag = useRef<{ x: number; y: number; left: number; top: number; moved: boolean } | null>(null);
  // can it get any bigger? only when the screen shows it smaller than its pixels
  const [zoomable, setZoomable] = useState(false);
  useEffect(() => {
    const measure = () => {
      const el = img.current;
      if (!el || !natural) return;
      setZoomable(natural.w > el.clientWidth + 1 || natural.h > el.clientHeight + 1);
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [natural, zoomed]);

  // Ctrl or Cmd + wheel zooms (a plain wheel does nothing); React's wheel listener is passive, so this one isn't
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      if (e.deltaY < 0 && zoomable) setZoomed(true);
      if (e.deltaY > 0) setZoomed(false);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [zoomable]);

  if (item.kind === "VIDEO") {
    // stepping away unmounts it, which pauses it
    return (
      <div className="flex size-full items-center justify-center p-4 sm:px-20" onClick={(e) => { if (e.target === e.currentTarget) onBackdrop(); }}>
        <video src={item.url} controls playsInline className="max-h-full max-w-full" />
      </div>
    );
  }
  if (broken) {
    return (
      <div className="flex flex-col items-center gap-3 text-center" role="alert">
        <p>This picture couldn't load.</p>
        <span className="flex gap-2">
          <button type="button" onClick={() => { setBroken(false); setAttempt((a) => a + 1); }}
                  className="rounded-md border border-white/40 px-3 py-1.5 text-sm outline-none hover:bg-white/10 focus-visible:ring-3 focus-visible:ring-white/60">Retry</button>
          <a href={item.url} target="_blank" rel="noopener noreferrer"
             className="rounded-md border border-white/40 px-3 py-1.5 text-sm outline-none hover:bg-white/10 focus-visible:ring-3 focus-visible:ring-white/60">Open original</a>
        </span>
      </div>
    );
  }
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (!zoomed || !box.current) return;
    drag.current = { x: e.clientX, y: e.clientY, left: box.current.scrollLeft, top: box.current.scrollTop, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || !box.current) return;
    if (Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 4) d.moved = true;
    box.current.scrollLeft = d.left - (e.clientX - d.x);
    box.current.scrollTop = d.top - (e.clientY - d.y);
  };
  const up = () => { setTimeout(() => { drag.current = null; }, 0); };
  const clickPicture = (e: MouseEvent) => {
    e.stopPropagation();
    if (drag.current?.moved) return;                                       // the end of a drag, not a click
    if (zoomed) setZoomed(false); else if (zoomable) setZoomed(true);
  };
  const limit = natural ? { maxWidth: `min(100%, ${natural.w * 2}px)`, maxHeight: `min(100%, ${natural.h * 2}px)` } : undefined;
  return (
    <div ref={box} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
         onClick={(e) => { if (e.target === e.currentTarget) onBackdrop(); }}
         className={cn("size-full", zoomed ? "cursor-grab overflow-auto active:cursor-grabbing" : "flex items-center justify-center p-4 sm:px-20")}>
      <img ref={img} key={attempt} src={item.url} alt={item.alt} draggable={false} onClick={clickPicture}
           onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} onError={() => setBroken(true)}
           style={zoomed ? undefined : limit}
           className={cn(zoomed ? "m-auto block max-w-none cursor-zoom-out" : "max-h-full max-w-full object-contain", !zoomed && zoomable && "cursor-zoom-in")} />
    </div>
  );
}
