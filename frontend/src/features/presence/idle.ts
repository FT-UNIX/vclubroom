import { useSyncExternalStore } from "react";

/** Whether this tab counts me as idle (no input for 10 minutes): PresenceHeartbeat writes it, my own badge reads it. */
let idle = false;
const listeners = new Set<() => void>();

export function setIdle(next: boolean) {
  if (next === idle) return;
  idle = next;
  listeners.forEach((listener) => listener());
}

export function useIdle(): boolean {
  // Server rendering (E43): nobody is idle on a page that's only being made
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener); }, () => idle, () => false);
}
