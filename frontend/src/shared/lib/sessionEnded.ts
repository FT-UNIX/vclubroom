import { useSyncExternalStore } from "react";

/**
 * EF-1 (#1221): the session ended under a page someone is using (it expired, the password changed elsewhere, an admin
 * logged them out). Instead of jumping to Log in, which would lose what they typed, the page stays and the shell says
 * so; Log in is their move. Nothing else toasts meanwhile.
 */
let ended = false;
/** RD-2 (#1236): "update" when the session ended at the 1.5.0 cut (UD-2), so Log in says "We've updated Clubroom." */
let reason: "update" | null = null;
const listeners = new Set<() => void>();

export function markSessionEnded(why: "update" | null = null) {
  if (ended) return;
  ended = true;
  reason = why;
  listeners.forEach((listener) => listener());
}

/** Why the session ended, for the Log in page's line: ?ended=update or ?ended=1. */
export const sessionEndReason = () => reason;

/**
 * SWW-2 (#1611): the first /api/me of a fresh visit answered SESSION_ENDED_BY_UPDATE (a carried-over login the 1.5.0
 * cut ended): Log in says why, even though this tab never knew the person.
 */
let freshEndedByUpdate = false;
export function noteFreshEndedByUpdate() { freshEndedByUpdate = true; }
export const endedByUpdateOnArrival = () => freshEndedByUpdate;

export function clearSessionEnded() {
  if (!ended) return;
  ended = false;
  reason = null;
  listeners.forEach((listener) => listener());
}

export const isSessionEnded = () => ended;

export function useSessionEnded(): boolean {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener); }, () => ended, () => false);
}
