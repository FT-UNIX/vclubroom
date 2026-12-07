/**
 * The crop dialog's geometry (E42-S01): the picture covers a square frame, can be zoomed (1 = just covers it) and moved,
 * and never leaves a gap. Offsets are where the picture's top-left corner sits in the frame, in frame pixels (≤ 0).
 */
export interface Crop { zoom: number; x: number; y: number }

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 4;

/** Scale from image pixels to frame pixels. */
export function scaleFor(width: number, height: number, frame: number, zoom: number): number {
  return Math.max(frame / width, frame / height) * zoom;
}

/** Keeps the picture covering the frame. */
export function clampCrop(crop: Crop, width: number, height: number, frame: number): Crop {
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, crop.zoom));
  const s = scaleFor(width, height, frame, zoom);
  const clamp = (v: number, size: number) => Math.min(0, Math.max(frame - size * s, v));
  return { zoom, x: clamp(crop.x, width), y: clamp(crop.y, height) };
}

/** Centred, just covering the frame. */
export function initialCrop(width: number, height: number, frame: number): Crop {
  const s = scaleFor(width, height, frame, 1);
  return { zoom: 1, x: (frame - width * s) / 2, y: (frame - height * s) / 2 };
}

/** Zooms around the frame's centre, so what's in the middle stays there. */
export function zoomTo(crop: Crop, zoom: number, width: number, height: number, frame: number): Crop {
  const before = scaleFor(width, height, frame, crop.zoom);
  const after = scaleFor(width, height, frame, Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom)));
  const c = frame / 2;
  return clampCrop({ zoom, x: c - ((c - crop.x) / before) * after, y: c - ((c - crop.y) / before) * after }, width, height, frame);
}

/** The square of the image (in image pixels) the frame shows: what goes into the saved picture. */
export function sourceRect(crop: Crop, width: number, height: number, frame: number) {
  const s = scaleFor(width, height, frame, crop.zoom);
  return { sx: -crop.x / s + 0, sy: -crop.y / s + 0, size: frame / s };      // + 0: no -0
}
