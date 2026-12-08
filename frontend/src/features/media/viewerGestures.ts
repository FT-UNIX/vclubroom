/**
 * The arithmetic of the phone viewer's gestures (E62-S02, MV-3), kept apart so it can be tested without a touch screen.
 * Points are relative to the centre of the stage; the picture is centred in it and scaled from its centre, so a point
 * L of the picture (from its centre, unscaled) shows at `t + s × L`.
 */
export type View = { s: number; x: number; y: number };
type Point = { x: number; y: number };
type Size = { w: number; h: number };

export const IDENTITY: View = { s: 1, x: 0, y: 0 };
export const MAX_ZOOM = 4;
export const DOUBLE_TAP_ZOOM = 2.5;

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** Keeps a zoomed picture from being dragged past its edges (and centred along a side that fits). */
export function clampView(v: View, picture: Size, stage: Size): View {
  const mx = Math.max(0, (picture.w * v.s - stage.w) / 2);
  const my = Math.max(0, (picture.h * v.s - stage.h) / 2);
  return { s: v.s, x: clamp(v.x, -mx, mx), y: clamp(v.y, -my, my) };
}

/** Zooms to `s` with the picture's point under `p` staying under `p` (double-tap zooms to the tapped point). */
export function zoomAt(v: View, s: number, p: Point): View {
  return { s, x: p.x - (s * (p.x - v.x)) / v.s, y: p.y - (s * (p.y - v.y)) / v.s };
}

/** A pinch: the point of the picture first under the fingers' midpoint stays under it as they move apart and travel. */
export type Pinch = { d0: number; s0: number; lx: number; ly: number };
export function startPinch(v: View, mid: Point, distance: number): Pinch {
  return { d0: Math.max(1, distance), s0: v.s, lx: (mid.x - v.x) / v.s, ly: (mid.y - v.y) / v.s };
}
export function pinchView(p: Pinch, mid: Point, distance: number): View {
  const s = clamp((p.s0 * distance) / p.d0, 0.7, MAX_ZOOM);          // a little under 1 while pinching; it springs back
  return { s, x: mid.x - s * p.lx, y: mid.y - s * p.ly };
}

/** After a pinch: back to fit when barely zoomed, else kept inside its edges. */
export function settleView(v: View, picture: Size, stage: Size): View {
  return v.s < 1.05 ? IDENTITY : clampView({ ...v, s: Math.min(v.s, MAX_ZOOM) }, picture, stage);
}

/** Which way a drag goes once it has moved enough to tell: sideways steps, down closes, up does nothing. */
export function swipeAxis(dx: number, dy: number): "x" | "y" | null {
  if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) return "x";
  if (dy > 10 && dy > Math.abs(dx)) return "y";
  return null;
}

/** A sideways swipe steps when it went a fifth of the way, or was flicked. */
export function swipeSteps(dx: number, ms: number, width: number) {
  const far = Math.abs(dx) > width * 0.2;
  const flick = Math.abs(dx) > 30 && Math.abs(dx) / Math.max(1, ms) > 0.5;
  return far || flick;
}

/** A swipe down closes past 120 px, or when flicked. */
export function swipeCloses(dy: number, ms: number) {
  return dy > 120 || (dy > 40 && dy / Math.max(1, ms) > 0.6);
}
