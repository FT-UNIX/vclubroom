import { useEffect, useRef } from "react";

/**
 * GP2-4 (#1810), A2-25's rule shared: an action whose button is replaced by another ("Add friend" by "Requested ·
 * Cancel", "Block" by "Unblock") would leave focus on the page. Put the returned ref on a wrapper that stays mounted;
 * when `state` changes and focus has been lost (nothing, or the page, has it), the first control in the wrapper gets it.
 * Focus that went somewhere on purpose (a dialog, another field) stays where it is.
 */
export function useFocusAfterSwap<T extends HTMLElement = HTMLSpanElement>(state: unknown) {
  const wrapper = useRef<T>(null);
  const before = useRef(state);
  useEffect(() => {
    if (Object.is(before.current, state)) return;
    before.current = state;
    const id = window.setTimeout(() => {
      const active = document.activeElement;
      if (active && active !== document.body) return;
      wrapper.current?.querySelector<HTMLElement>("button:not([disabled]), a[href], [tabindex]:not([tabindex='-1'])")?.focus();
    }, 0);
    return () => window.clearTimeout(id);
  }, [state]);
  return wrapper;
}
