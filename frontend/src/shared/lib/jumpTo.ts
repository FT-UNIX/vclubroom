/** How long a jumped-to item stays highlighted (PT-14). */
export const JUMP_HIGHLIGHT_MS = 2_000;

/**
 * PT-14: bring an item into the middle of the view, highlight it for 2 s (the highlight border and the duck-soft fill,
 * theme.css [data-jump-target]) and move focus to it, so a screen reader reads it. Used for a notification's post or
 * comment (#981). Smooth only when motion is welcome.
 */
export function jumpTo(element: HTMLElement): void {
  const smooth = typeof window.matchMedia === "function" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  element.scrollIntoView?.({ block: "center", behavior: smooth ? "smooth" : "auto" });
  if (!element.hasAttribute("tabindex")) element.setAttribute("tabindex", "-1");
  element.focus({ preventScroll: true });
  element.setAttribute("data-jump-target", "");
  setTimeout(() => element.removeAttribute("data-jump-target"), JUMP_HIGHLIGHT_MS);
}
