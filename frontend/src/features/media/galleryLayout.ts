import type { MediaItem } from "./MediaView";

export type Layout = { cols: string; aspect: number; tiles: number };

/** MV-1: by count, so a post never grows taller than one picture's worth. */
export function layoutFor(n: number): Layout {
  if (n === 2) return { cols: "grid-cols-2 grid-rows-1", aspect: 2, tiles: 2 };
  if (n === 3) return { cols: "grid-cols-2 grid-rows-2 [&>*:first-child]:row-span-2", aspect: 4 / 3, tiles: 3 };
  return { cols: "grid-cols-2 grid-rows-2", aspect: 1, tiles: 4 };
}

/** Pictures and videos go in the gallery's tiles; audio plays under it. */
export const isVisual = (m: MediaItem) => m.kind !== "AUDIO";

/** The tallest a gallery gets, in rem: 20 in chat (compact), 28 elsewhere. */
export const maxHeightRem = (compact: boolean) => (compact ? 20 : 28);

/** The width of a several-picture gallery at its shape. */
export const groupWidth = (layout: Layout, compact: boolean) =>
  compact ? `min(100%, 400px, ${maxHeightRem(compact) * layout.aspect}rem)` : `min(100%, ${maxHeightRem(compact) * layout.aspect}rem)`;

/** One picture's box: its own shape when its size is known (square until then), as wide as the height cap allows. */
export function singleBox(size: { w: number; h: number } | null, compact: boolean) {
  const ratio = size ? size.w / size.h : 1;
  return { aspectRatio: ratio, width: `min(100%, ${maxHeightRem(compact) * ratio}rem${size ? `, ${size.w}px` : ""}${compact ? ", 400px" : ""})` };
}
