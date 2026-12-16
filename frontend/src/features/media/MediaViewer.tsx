import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { ChevronLeftIcon, ChevronRightIcon, DownloadIcon, ExternalLinkIcon, XIcon } from "lucide-react";
import { type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent, useEffect, useRef, useState } from "react";
import { cn } from "@/shared/lib/utils";
import type { ViewerItem } from "./MediaGallery";
import {
  clampView, DOUBLE_TAP_ZOOM, IDENTITY, type Pinch, pinchView, settleView, startPinch, swipeAxis, swipeCloses, swipeSteps, type View, zoomAt,
} from "./viewerGestures";

const barButton = "inline-flex size-11 items-center justify-center rounded-full text-white/90 outline-hidden hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-white";
/** A chip that stays findable over a dark picture or the dark backdrop, in both themes. */
const arrowButton = "absolute top-1/2 inline-flex size-11 -translate-y-1/2 items-center justify-center rounded-full border border-white/12 bg-[rgb(23_27_48/0.75)] text-white outline-hidden hover:bg-[rgb(23_27_48/0.9)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-white pointer-coarse:hidden";

const matches = (query: string) => window.matchMedia?.(query).matches ?? false;
/** Reduce Motion (MV-5): pictures swap at once; swipes still work. */
const reducedMotion = () => matches("(prefers-reduced-motion: reduce)");
const SETTLE_MS = 200;
const GAP = 16;                                                              // px between pictures while swiping
const EDGE = 20;                                                             // px at the screen edges left to the system

/**
 * The picture viewer (E62-S01, MV-2 and MV-5): full screen over a dark backdrop, the picture as large as fits (never
 * past twice its size), "2 / 4", Open original, Download and Close on top, Previous and Next at the edges (no wrap),
 * thumbnails below. Left/Right step, Home/End jump, Esc closes; clicking the backdrop closes, the wheel doesn't step.
 * Clicking a picture bigger than the screen toggles fit and actual size; drag pans; Ctrl or Cmd + wheel zooms too.
 * On touch screens (E62-S02, MV-3) the bars float over the picture and a tap hides them; swipes step and close, and
 * pinch or double-tap zooms. Loaded only when first opened.
 */
export default function MediaViewer({ items, index, onIndex, onClose }: {
  items: ViewerItem[]; index: number; onIndex: (i: number) => void; onClose: () => void;
}) {
  const item = items[index]!;
  const count = items.length;
  const closeRef = useRef<HTMLButtonElement>(null);
  const [bars, setBars] = useState(true);
  const [pull, setPull] = useState(0);                                       // swiping down: how far, in px; fades the backdrop
  const share = useShareableFile(item);
  const step = (to: number) => { if (to >= 0 && to < count) onIndex(to); };
  const onKeyDown = (e: KeyboardEvent) => {
    const to = e.key === "ArrowLeft" ? index - 1 : e.key === "ArrowRight" ? index + 1 : e.key === "Home" ? 0 : e.key === "End" ? count - 1 : null;
    if (to === null) return;
    e.preventDefault();
    step(to);
  };
  // hidden bars stay in the tab order; focusing into them shows them again
  const hideable = cn("motion-safe:transition-opacity", (!bars || pull > 0) && "pointer-events-none opacity-0");   // and while pulling down
  return (
    <DialogPrimitive.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogPrimitive.Portal>
        {/* phones: solid, so the counter never sits over the page (it showed through at 8% in light) */}
        <DialogPrimitive.Backdrop className={cn("fixed inset-0 z-50 bg-[rgb(5_6_14/0.92)] max-sm:bg-[rgb(5_6_14)]",
                                                    pull === 0 && "motion-safe:transition-opacity motion-safe:duration-200")}
                                  style={pull > 0 ? { opacity: Math.max(0.4, 1 - pull / 400) } : undefined} />
        <DialogPrimitive.Popup data-media-viewer aria-label="Picture viewer" initialFocus={closeRef} finalFocus={false} onKeyDown={onKeyDown}
                               className="fixed inset-0 z-50 flex touch-none flex-col overscroll-contain text-white outline-hidden">
          <div onFocus={() => setBars(true)}
               className={cn("flex shrink-0 items-center justify-between gap-2 py-2",
                             "pointer-coarse:absolute pointer-coarse:inset-x-0 pointer-coarse:top-0 pointer-coarse:z-10 pointer-coarse:pb-10",
                             "pointer-coarse:pt-[max(0.5rem,var(--sa-top))] pl-[max(0.75rem,var(--sa-left))] pr-[max(0.75rem,var(--sa-right))] pointer-coarse:bg-linear-to-b pointer-coarse:from-[rgb(5_6_14/0.85)] pointer-coarse:to-transparent",
                             hideable)}>
            <span aria-hidden="true" className="font-mono text-sm tabular-nums">{index + 1} / {count}</span>
            <span aria-live="polite" className="sr-only">Picture {index + 1} of {count}</span>
            <span className="flex items-center gap-1">
              <a href={item.url} target="_blank" rel="noopener noreferrer" className={barButton} aria-label="Open original" title="Open original">
                <ExternalLinkIcon aria-hidden="true" className="size-5" />
              </a>
              <a href={item.url} download={item.name ?? ""} onClick={share} className={barButton} aria-label="Download" title="Download">
                <DownloadIcon aria-hidden="true" className="size-5" />
              </a>
              <DialogPrimitive.Close ref={closeRef} className={barButton} aria-label="Close" title="Close (Esc)">
                <XIcon aria-hidden="true" className="size-6" />
              </DialogPrimitive.Close>
            </span>
          </div>
          <div className="relative flex min-h-0 flex-1 items-center justify-center">
            <Stage key={index} item={item} prev={items[index - 1]} next={items[index + 1]} onBackdrop={onClose}
                   onStep={(by) => step(index + by)} onTap={() => setBars((b) => !b)} onPull={setPull} />
            {index > 0 && (
              <button type="button" onClick={() => step(index - 1)} aria-label="Previous picture" title="Previous picture (←)"
                      className={cn(arrowButton, "left-[max(0.75rem,var(--sa-left))]")}>
                <ChevronLeftIcon aria-hidden="true" className="size-7" />
              </button>
            )}
            {index < count - 1 && (
              <button type="button" onClick={() => step(index + 1)} aria-label="Next picture" title="Next picture (→)"
                      className={cn(arrowButton, "right-[max(0.75rem,var(--sa-right))]")}>
                <ChevronRightIcon aria-hidden="true" className="size-7" />
              </button>
            )}
          </div>
          <p className={cn("shrink-0 truncate px-4 pt-1 text-center text-sm text-white/60",
                           "pointer-coarse:pointer-events-none pointer-coarse:absolute pointer-coarse:inset-x-0 pointer-coarse:bottom-0 pointer-coarse:pt-10",
                           "pointer-coarse:pb-[max(0.75rem,var(--sa-bottom))] pointer-coarse:bg-linear-to-t pointer-coarse:from-[rgb(5_6_14/0.85)] pointer-coarse:to-transparent",
                           (!bars || pull > 0) && "opacity-0", "motion-safe:transition-opacity")}>{item.alt}</p>
          {count > 1 && (
            <div role="group" aria-label="All pictures" className="flex shrink-0 touch-pan-x justify-center gap-2 overflow-x-auto overscroll-contain px-4 py-3 max-sm:hidden">
              {items.map((m, i) => (
                <button key={m.id ?? m.url ?? i} type="button" onClick={() => onIndex(i)} aria-label={m.alt && m.alt !== "Picture" ? `Picture ${i + 1}: ${m.alt}` : `Picture ${i + 1}`} aria-current={i === index || undefined}
                        className={cn("size-14 shrink-0 overflow-hidden rounded-md outline-hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-white",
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

/**
 * MV-3: on touch screens, Download opens the share sheet with the file (Save Image is there), where the browser can
 * share files. The file is fetched while it's shown, because the share must start right in the tap. Elsewhere, and
 * until it has arrived, the link downloads as usual.
 */
function useShareableFile(item: ViewerItem) {
  const file = useRef<{ url: string; file: File } | null>(null);
  const { url, name } = item;
  useEffect(() => {
    if (!url || !matches("(pointer: coarse)") || typeof navigator.canShare !== "function") return;
    let live = true;
    void fetch(url).then((r) => (r.ok ? r.blob() : null)).then((blob) => {
      if (!live || !blob) return;
      const shared = new File([blob], name || decodeURIComponent(url.split("/").pop() || "picture"), { type: blob.type });
      if (navigator.canShare({ files: [shared] })) file.current = { url, file: shared };
    }).catch(() => {});
    return () => { live = false; };
  }, [url, name]);
  return (e: MouseEvent<HTMLAnchorElement>) => {
    const ready = file.current && file.current.url === url ? file.current.file : null;
    if (!ready) return;                                                      // a plain download
    e.preventDefault();
    navigator.share({ files: [ready] }).catch(() => {});                     // closing the sheet is fine
  };
}

type Gesture =
  | { kind: "pending" | "swipe-x" | "swipe-y"; x: number; y: number; at: number }
  | { kind: "pan"; x: number; y: number; from: View; afterPinch?: boolean }
  | { kind: "pinch"; pinch: Pinch };

/**
 * One picture or video, fitted. Mouse: a picture bigger than the screen zooms to actual size on click and pans by
 * dragging. Touch (MV-3): swipe sideways to step (the next picture follows the finger), down to close; tap toggles the
 * bars; pinch or double-tap zooms, and while zoomed one finger pans instead of stepping.
 */
function Stage({ item, prev, next, onBackdrop, onStep, onTap, onPull }: {
  item: ViewerItem; prev?: ViewerItem; next?: ViewerItem; onBackdrop: () => void;
  onStep: (by: 1 | -1) => void; onTap: () => void; onPull: (px: number) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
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

  // touch
  const [view, setViewState] = useState<View>(IDENTITY);
  const viewNow = useRef<View>(IDENTITY);
  const setView = (v: View) => { viewNow.current = v; setViewState(v); };
  const [shift, setShift] = useState({ x: 0, y: 0, settle: false });
  const [touching, setTouching] = useState(false);
  const points = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<Gesture | null>(null);
  const lastTap = useRef<{ at: number; x: number; y: number } | null>(null);
  const timers = useRef<number[]>([]);
  const lastPointer = useRef("mouse");
  useEffect(() => () => { timers.current.forEach((t) => window.clearTimeout(t)); }, []);
  const later = (fn: () => void, ms: number) => { timers.current.push(window.setTimeout(fn, ms)); };
  const canZoom = item.kind !== "VIDEO" && !broken;
  const reduced = reducedMotion();

  const centre = (p: { x: number; y: number }) => {
    const r = box.current!.getBoundingClientRect();
    return { x: p.x - (r.left + r.width / 2), y: p.y - (r.top + r.height / 2) };
  };
  const sizes = () => {
    const stage = { w: box.current?.clientWidth ?? 0, h: box.current?.clientHeight ?? 0 };
    return [img.current ? { w: img.current.offsetWidth, h: img.current.offsetHeight } : stage, stage] as const;
  };
  const twoFingers = () => {
    const [a, b] = [...points.current.values()] as [{ x: number; y: number }, { x: number; y: number }];
    return { mid: centre({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }), distance: Math.hypot(a.x - b.x, a.y - b.y) };
  };
  const unshift = () => { setShift({ x: 0, y: 0, settle: true }); onPull(0); };

  const tap = (x: number, y: number) => {
    const now = Date.now();
    const before = lastTap.current;
    if (canZoom && before && now - before.at < 300 && Math.hypot(x - before.x, y - before.y) < 30) {
      // double-tap: zoom in to the tapped point, or back out
      lastTap.current = null;
      timers.current.forEach((t) => window.clearTimeout(t));
      const v = viewNow.current;
      setView(v.s > 1.05 ? IDENTITY : clampView(zoomAt(v, DOUBLE_TAP_ZOOM, centre({ x, y })), ...sizes()));
      return;
    }
    lastTap.current = { at: now, x, y };
    if (canZoom) later(() => { if (lastTap.current?.at === now) onTap(); }, 300);   // wait: it may be a double-tap
    else onTap();
  };

  const down = (e: PointerEvent<HTMLDivElement>) => {
    lastPointer.current = e.pointerType;
    if (e.pointerType !== "touch") {
      if (!zoomed || !box.current) return;
      drag.current = { x: e.clientX, y: e.clientY, left: box.current.scrollLeft, top: box.current.scrollTop, moved: false };
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }
    const target = e.target as Element;
    if (target.closest("button, a")) return;                                  // Retry and Open original stay buttons
    // the system's back gestures start at the screen edges (iOS from the left, Android from either): leave them be
    if (e.clientX < EDGE || e.clientX > window.innerWidth - EDGE) return;
    if (target instanceof HTMLVideoElement && e.clientY > target.getBoundingClientRect().bottom - 56) return;   // its controls
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* a synthetic pointer */ }
    points.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    setTouching(true);
    if (points.current.size === 2 && canZoom) {
      const { mid, distance } = twoFingers();
      gesture.current = { kind: "pinch", pinch: startPinch(viewNow.current, mid, distance) };
      setShift({ x: 0, y: 0, settle: false });
      onPull(0);
    } else if (points.current.size === 1) {
      gesture.current = viewNow.current.s > 1
        ? { kind: "pan", x: e.clientX, y: e.clientY, from: viewNow.current }
        : { kind: "pending", x: e.clientX, y: e.clientY, at: Date.now() };
    }
  };

  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "touch") {
      const d = drag.current;
      if (!d || !box.current) return;
      if (Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 4) d.moved = true;
      box.current.scrollLeft = d.left - (e.clientX - d.x);
      box.current.scrollTop = d.top - (e.clientY - d.y);
      return;
    }
    if (!points.current.has(e.pointerId)) return;
    points.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (!g) return;
    if (g.kind === "pinch") {
      if (points.current.size < 2) return;
      const { mid, distance } = twoFingers();
      setView(pinchView(g.pinch, mid, distance));
      return;
    }
    const dx = e.clientX - g.x, dy = e.clientY - g.y;
    if (g.kind === "pan") { setView(clampView({ s: g.from.s, x: g.from.x + dx, y: g.from.y + dy }, ...sizes())); return; }
    if (g.kind === "pending") {
      const axis = swipeAxis(dx, dy);
      if (!axis) return;
      g.kind = axis === "x" ? "swipe-x" : "swipe-y";
    }
    if (g.kind === "swipe-x") {
      const edge = (dx > 0 && !prev) || (dx < 0 && !next);                    // nothing that way: it resists
      setShift({ x: edge ? dx / 3 : dx, y: 0, settle: false });
    } else {
      const downBy = Math.max(0, dy);
      setShift({ x: 0, y: downBy, settle: false });
      onPull(downBy);
    }
  };

  const up = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "touch") { setTimeout(() => { drag.current = null; }, 0); return; }
    if (!points.current.delete(e.pointerId)) return;
    const g = gesture.current;
    if (g?.kind === "pinch") {
      setView(settleView(viewNow.current, ...sizes()));
      const [rest] = [...points.current.values()];
      // the finger left behind pans; lifting it is the end of the pinch, not a tap
      gesture.current = rest ? { kind: "pan", x: rest.x, y: rest.y, from: viewNow.current, afterPinch: true } : null;
      if (!rest) setTouching(false);
      return;
    }
    if (points.current.size > 0) return;
    gesture.current = null;
    setTouching(false);
    if (!g) return;
    const dx = e.clientX - g.x, dy = e.clientY - g.y;
    if (g.kind === "pan") { if (!g.afterPinch && Math.abs(dx) + Math.abs(dy) < 10) tap(e.clientX, e.clientY); return; }
    if (g.kind === "pending") { tap(e.clientX, e.clientY); return; }
    const ms = Date.now() - g.at;
    if (g.kind === "swipe-x") {
      const by = dx < 0 ? 1 : -1;
      const width = box.current?.clientWidth ?? window.innerWidth;
      if ((by === 1 ? next : prev) && swipeSteps(dx, ms, width)) {
        if (reduced) { onStep(by); return; }
        setShift({ x: -by * (width + GAP), y: 0, settle: true });              // slide the rest of the way, then swap
        later(() => onStep(by), SETTLE_MS);
      } else unshift();
      return;
    }
    if (swipeCloses(dy, ms)) onBackdrop();
    else unshift();
  };

  const cancel = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "touch") { drag.current = null; return; }
    points.current.clear();
    gesture.current = null;
    setTouching(false);
    unshift();
    setView(settleView(viewNow.current, ...sizes()));
  };

  const clickBackdrop = (e: MouseEvent) => {
    if (lastPointer.current === "touch") return;                              // touch closes by swiping down
    if (e.target === e.currentTarget || e.target === wrap.current) onBackdrop();
  };
  const clickPicture = (e: MouseEvent) => {
    e.stopPropagation();
    if (lastPointer.current === "touch") return;                              // touch zooms by double-tap and pinch
    if (drag.current?.moved) return;                                         // the end of a drag, not a click
    if (zoomed) setZoomed(false); else if (zoomable) setZoomed(true);
  };

  const motion = (on: boolean) => (on && !reduced ? `transform ${SETTLE_MS}ms ease-out` : undefined);
  const slide: CSSProperties = {
    transform: `translate3d(${shift.x}px, ${shift.y}px, 0) scale(${1 - Math.min(1, shift.y / 300) * 0.2})`,
    transition: motion(shift.settle),
  };
  const limit = natural ? { maxWidth: `min(100%, ${natural.w * 2}px)`, maxHeight: `min(100%, ${natural.h * 2}px)` } : undefined;
  const touchZoom: CSSProperties | undefined = view === IDENTITY && !touching ? undefined
    : { transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})`, transition: motion(!touching) };

  let content;
  if (item.kind === "VIDEO") {
    // stepping away unmounts it, which pauses it
    content = <video src={item.url} controls playsInline className="max-h-full max-w-full" />;
  } else if (broken) {
    content = (
      <div className="flex flex-col items-center gap-3 text-center" role="alert">
        <p>This picture couldn't load.</p>
        <span className="flex gap-2">
          <button type="button" onClick={() => { setBroken(false); setAttempt((a) => a + 1); }}
                  className="rounded-md border border-white/40 px-3 py-1.5 text-sm outline-hidden hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-white">Try again</button>
          <a href={item.url} target="_blank" rel="noopener noreferrer"
             className="rounded-md border border-white/40 px-3 py-1.5 text-sm outline-hidden hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-white">Open original</a>
        </span>
      </div>
    );
  } else {
    content = (
      <img ref={img} key={attempt} src={item.url} alt={item.alt} draggable={false} onClick={clickPicture}
           onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} onError={() => setBroken(true)}
           style={zoomed ? undefined : { ...limit, ...touchZoom }}
           className={cn(zoomed ? "m-auto block max-w-none cursor-zoom-out" : "max-h-full max-w-full object-contain", !zoomed && zoomable && "cursor-zoom-in")} />
    );
  }
  return (
    <div ref={box} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={cancel} onClick={clickBackdrop}
         className={cn("relative size-full touch-none select-none", zoomed ? "cursor-grab overflow-auto active:cursor-grabbing" : "overflow-hidden")}>
      {/* zoomed with the mouse, the picture scrolls inside the box as before; otherwise this frame moves with swipes */}
      <div ref={wrap} style={zoomed ? undefined : slide}
           className={zoomed ? "contents" : "flex size-full items-center justify-center p-4 sm:px-20 pointer-coarse:p-0"}>
        {content}
      </div>
      {shift.x !== 0 && prev && <Peek item={prev} side={-1} shift={shift.x} transition={motion(shift.settle)} />}
      {shift.x !== 0 && next && <Peek item={next} side={1} shift={shift.x} transition={motion(shift.settle)} />}
    </div>
  );
}

/** The neighbour coming in from the side while swiping. */
function Peek({ item, side, shift, transition }: { item: ViewerItem; side: 1 | -1; shift: number; transition?: string }) {
  return (
    <div aria-hidden="true" style={{ transform: `translate3d(calc(${side * 100}% + ${side * GAP + shift}px), 0, 0)`, transition }}
         className="pointer-events-none absolute inset-0 flex items-center justify-center p-4 sm:px-20 pointer-coarse:p-0">
      {item.kind === "VIDEO"
        ? <video src={item.url} preload="metadata" muted playsInline className="max-h-full max-w-full" />
        : <img src={item.url} alt="" draggable={false} className="max-h-full max-w-full object-contain" />}
    </div>
  );
}
