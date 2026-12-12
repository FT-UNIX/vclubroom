import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

/**
 * False on the server and while React hydrates the server's HTML, true after (and at once on a client-side render).
 * For what only the browser knows, such as its storage: render the server's answer first, then the browser's, so
 * hydration sees the same HTML (E43-S06).
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(subscribe, () => true, () => false);
}
