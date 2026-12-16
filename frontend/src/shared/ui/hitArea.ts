/**
 * #1814 (LY-5 revised): on any device with a touch screen (any-pointer: coarse), a touch laptop too, not only a phone;
 * visible sizes stay with pointer: coarse. Spacing that keeps two boxes apart follows the boxes (any-pointer).
 * E57-S04 (design review): a small control keeps its look but gets a 44 × 44 px touch target, from an invisible
 * ::after centred on it (at least as wide as the control). The element needs `relative` (included). Where two such
 * controls sit side by side, their row needs enough gap on touch that the boxes don't overlap.
 */
export const HIT_AREA_44 =
  "relative any-pointer-coarse:after:absolute any-pointer-coarse:after:top-1/2 any-pointer-coarse:after:left-1/2 any-pointer-coarse:after:h-11 any-pointer-coarse:after:w-[max(100%,2.75rem)] any-pointer-coarse:after:-translate-x-1/2 any-pointer-coarse:after:-translate-y-1/2";
