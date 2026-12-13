/**
 * KJ-2 (#1378): F6 takes keyboard focus into the toasts; after a toast's action, focus goes back to whatever had it
 * before, not to the page's body. Remembers the last element focused outside the toaster.
 */
let lastOutside: HTMLElement | null = null;

if (typeof document !== "undefined") {
  document.addEventListener("focusin", (event) => {
    const target = event.target;
    if (target instanceof HTMLElement && !target.closest("[data-sonner-toaster]")) lastOutside = target;
  }, true);
}

/** Wraps a toast action's onClick: runs it, then puts focus back where it was before the toasts took it. */
export function thenFocusBack<A extends unknown[]>(run?: (...args: A) => void): (...args: A) => void {
  return (...args: A) => {
    run?.(...args);
    const back = lastOutside;
    if (back?.isConnected) requestAnimationFrame(() => back.focus());
  };
}
