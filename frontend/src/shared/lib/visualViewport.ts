/**
 * The keyboard on iOS (release-1-5-gaps.md SA-1): Safari ignores interactive-widget=resizes-content, so the layout
 * keeps its height under the on-screen keyboard and dvh doesn't shrink. Two variables on <html> from
 * window.visualViewport fix that for the surfaces that must stay above it:
 *   --vv-height       the height you can see (the chat frame, AppLayout)
 *   --keyboard-inset  how much of the layout the keyboard covers (bottom sheets)
 * Elsewhere (Android with resizes-content, desktops) the visual viewport is the layout's, so they change nothing.
 * Pinch-zoom also shrinks the visual viewport: the variables keep their last values while zoomed.
 */
export function trackVisualViewport(target: Window = window): () => void {
  const vv = target.visualViewport;
  if (!vv) return () => {};
  const root = target.document.documentElement;
  const update = () => {
    if (vv.scale > 1.01) return;
    root.style.setProperty("--vv-height", `${Math.round(vv.height)}px`);
    root.style.setProperty("--keyboard-inset", `${Math.max(0, Math.round(target.innerHeight - vv.height - vv.offsetTop))}px`);
  };
  update();
  vv.addEventListener("resize", update);
  vv.addEventListener("scroll", update);
  return () => {
    vv.removeEventListener("resize", update);
    vv.removeEventListener("scroll", update);
  };
}
