import { useSyncExternalStore } from "react";

/** Whether a media query matches now, kept up to date ("(min-width: 64rem)"). False where there's no window. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia?.(query);
      list?.addEventListener("change", onChange);
      return () => list?.removeEventListener("change", onChange);
    },
    () => !!window.matchMedia?.(query).matches,
    () => false,
  );
}
