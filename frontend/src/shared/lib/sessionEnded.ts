import { useSyncExternalStore } from "react";

/**
 * EF-1 (#1221): the session ended under a page someone is using (it expired, the password changed elsewhere, an admin
 * logged them out). Instead of jumping to Log in, which would lose what they typed, the page stays and the shell says
 * so; Log in is their move. Nothing else toasts meanwhile.
 */
let ended = false;
const listeners = new Set<() => void>();

export function markSessionEnded() {
  if (ended) return;
  ended = true;
  listeners.forEach((listener) => listener());
}

export function clearSessionEnded() {
  if (!ended) return;
  ended = false;
  listeners.forEach((listener) => listener());
}

export const isSessionEnded = () => ended;

export function useSessionEnded(): boolean {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener); }, () => ended, () => false);
}
