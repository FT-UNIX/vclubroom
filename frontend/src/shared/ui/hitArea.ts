/**
 * E57-S04 (design review): a small control keeps its look but gets a 44 × 44 px touch target, from an invisible
 * ::after centred on it (at least as wide as the control). The element needs `relative` (included). Where two such
 * controls sit side by side, their row needs enough gap on touch that the boxes don't overlap.
 */
export const HIT_AREA_44 =
  "relative pointer-coarse:after:absolute pointer-coarse:after:top-1/2 pointer-coarse:after:left-1/2 pointer-coarse:after:h-11 pointer-coarse:after:w-[max(100%,2.75rem)] pointer-coarse:after:-translate-x-1/2 pointer-coarse:after:-translate-y-1/2";
