/**
 * M-7 (#1726): the browser's text size can change while a page is open (the setting, or a phone's text slider), and
 * Chromium tells neither a resize nor a "(max-height: 32.5rem)" listener until the window's size changes. One hidden
 * box 1rem wide, under a ResizeObserver, sees every root font size change: data-large-text (textSize.ts) and data-short
 * (visualViewport.ts) are read again then. One box for the page, however many listen.
 */
const listeners = new Set<() => void>();
let stop: (() => void) | null = null;

function start() {
  if (typeof ResizeObserver === "undefined" || typeof document === "undefined") return null;
  const box = document.createElement("div");
  box.setAttribute("aria-hidden", "true");
  box.dataset.rootFontSize = "";
  box.style.cssText = "position:absolute;top:0;left:0;width:1rem;height:0;visibility:hidden;pointer-events:none;contain:strict";
  document.documentElement.append(box);
  let width = box.getBoundingClientRect().width;
  const observer = new ResizeObserver(() => {
    const now = box.getBoundingClientRect().width;
    if (now === width) return;                      // its first report, or nothing changed
    width = now;
    listeners.forEach((listener) => listener());
  });
  observer.observe(box);
  return () => { observer.disconnect(); box.remove(); };
}

/** Calls `onChange` whenever the root font size changes; returns the unsubscribe. */
export function watchRootFontSize(onChange: () => void): () => void {
  listeners.add(onChange);
  stop ??= start();
  return () => {
    listeners.delete(onChange);
    if (listeners.size === 0) { stop?.(); stop = null; }
  };
}
