import { useEffect, useSyncExternalStore } from "react";

/**
 * EF-1 (#1221): the session ended under a page someone is using (it expired, the password changed elsewhere, an admin
 * logged them out). Instead of jumping to Log in, the URL and the drafts stay and the shell says so; Log in is their
 * move. Nothing else toasts meanwhile. U-293 A (#1436): what was cached of theirs goes at once (the query client), the
 * live connection closes, and a members' page shows only "Your session ended. Log in again to carry on." (RequireAuth).
 */
let ended = false;
/** RD-2 (#1236): "update" when the session ended at the 1.5.0 cut (UD-2), so Log in says "We've updated Clubroom." */
let reason: "update" | null = null;
let focusWasInMain = false;
const listeners = new Set<() => void>();

export function markSessionEnded(why: "update" | null = null) {
  if (ended) return;
  ended = true;
  reason = why;
  // F1436-2: noted before the page's body goes, which drops focus to the document
  focusWasInMain = typeof document !== "undefined" && !!document.activeElement?.closest("main");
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

/** Whether focus was inside the page's main area when the session ended (then the line that replaces it takes it). */
export const focusWasInMainAtEnd = () => focusWasInMain;

/** Runs `listener` each time the session is marked ended (not when it's cleared). Returns the way to stop. */
export function onSessionEnded(listener: () => void): () => void {
  const heard = () => { if (ended) listener(); };
  listeners.add(heard);
  return () => { listeners.delete(heard); };
}

export function useSessionEnded(): boolean {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener); }, () => ended, () => false);
}

/** How many members' pages (RequireAuth) are on screen: the Next app's full load on the ended signal goes by it. */
let membersPages = 0;
export function useMembersPage() {
  useEffect(() => {
    membersPages += 1;
    return () => { membersPages -= 1; };
  }, []);
}
export const membersPageShown = () => membersPages > 0;
