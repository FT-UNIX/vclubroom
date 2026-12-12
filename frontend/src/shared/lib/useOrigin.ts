import { useSyncExternalStore } from "react";

const never = () => () => {};

/**
 * This site's address (https://clubroom.example), for text that shows it. Empty on the server, which renders before
 * it knows which address the visitor used; the browser fills it in right after hydration (E43-S07).
 */
export function useOrigin(): string {
  return useSyncExternalStore(never, () => window.location.origin, () => "");
}
