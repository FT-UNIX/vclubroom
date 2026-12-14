/** How long after the load event and idle time the code that can wait follows. */
export const SETTLE_MS = 2000;

/**
 * Runs `then` once the page has settled: after the load event, idle time and SETTLE_MS (#1556, the size budget). For
 * code no first paint needs (push's bridge, the realtime client), so a page's first visit doesn't fetch it. Returns
 * the cancel.
 */
export function afterPageSettles(then: () => void): () => void {
  let timer: number | undefined;
  let idle: number | undefined;
  let cancelled = false;
  const later = () => {
    const go = () => { if (!cancelled) timer = window.setTimeout(then, SETTLE_MS); };
    if ("requestIdleCallback" in window) idle = window.requestIdleCallback(go);
    else go();
  };
  if (document.readyState === "complete") later();
  else window.addEventListener("load", later, { once: true });
  return () => {
    cancelled = true;
    window.removeEventListener("load", later);
    if (idle !== undefined) window.cancelIdleCallback(idle);
    window.clearTimeout(timer);
  };
}
