import { type PointerEvent as ReactPointerEvent, useRef } from "react";
import { cn } from "@/shared/lib/utils";

/** Past this share of the sheet's height, or this fast (px per ms), letting go closes it (PK-3). */
const CLOSE_SHARE = 0.3;
const CLOSE_SPEED = 0.5;

/**
 * A sheet's grab handle (PK-3, #1176): drag it down to close the sheet, which follows the finger and springs back if
 * let go too early. Where the sheet has no visible Close, the handle is that button too, for keyboards and screen
 * readers ("Close"); where it has one, the handle is for fingers only.
 */
export function SheetHandle({ onClose, button = true, className }: { onClose: () => void; button?: boolean; className?: string }) {
  const drag = useRef<{ y: number; at: number; sheet: HTMLElement } | null>(null);
  const moved = useRef(0);

  const down = (event: ReactPointerEvent<HTMLElement>) => {
    const sheet = event.currentTarget.closest<HTMLElement>("[data-slot=dialog-content]");
    if (!sheet || event.button !== 0) return;
    // A pointer that's already gone (lifted, cancelled) throws NotFoundError, in browsers and in jsdom 31.1 (#415):
    // the drag then goes on without capture rather than failing
    try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch { /* no capture */ }
    drag.current = { y: event.clientY, at: performance.now(), sheet };
    moved.current = 0;
    sheet.style.transition = "none";
  };
  const move = (event: ReactPointerEvent<HTMLElement>) => {
    const now = drag.current;
    if (!now) return;
    moved.current = Math.max(0, event.clientY - now.y);                   // down only
    now.sheet.style.transform = `translateY(${moved.current}px)`;
  };
  const up = () => {
    const now = drag.current;
    if (!now) return;
    drag.current = null;
    const speed = moved.current / Math.max(1, performance.now() - now.at);
    now.sheet.style.transition = "";
    if (moved.current > now.sheet.offsetHeight * CLOSE_SHARE || (moved.current > 24 && speed > CLOSE_SPEED)) onClose();
    else now.sheet.style.transform = "";                                  // springs back
  };
  const handlers = { onPointerDown: down, onPointerMove: move, onPointerUp: up, onPointerCancel: up };
  const bar = <span aria-hidden="true" className="block h-1.5 w-9 rounded-full bg-border" />;

  return button ? (
    <button type="button" aria-label="Close" {...handlers}
            // a click that ends a drag isn't a tap on Close
            onClick={() => { if (moved.current < 4) onClose(); }}
            className={cn("mx-auto flex h-6 w-20 touch-none items-start justify-center rounded-full outline-hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring", className)}>
      {bar}
    </button>
  ) : (
    <span aria-hidden="true" {...handlers} className={cn("flex h-6 w-20 touch-none items-start justify-center", className)}>{bar}</span>
  );
}
