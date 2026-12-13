import { useEffect, useSyncExternalStore } from "react";

/**
 * EF-1 (#1221): the session ended under a page someone is using (it expired, the password changed elsewhere, an admin
 * logged them out). Instead of jumping to Log in, the URL and the drafts stay and the shell says so; Log in is their
 * move. Nothing else toasts meanwhile. U-293 A (#1436): what was cached of theirs goes at once (the query client), the
 * live connection closes, and a members' page shows only "Log in again to see this page." (RequireAuth).
 */
let ended = false;
let focusWasInMain = false;
const listeners = new Set<() => void>();

export function markSessionEnded() {
  if (ended) return;
  ended = true;
  // F1436-2: noted before the page's body goes, which drops focus to the document
  focusWasInMain = typeof document !== "undefined" && !!document.activeElement?.closest("main");
  listeners.forEach((listener) => listener());
}

export function clearSessionEnded() {
  if (!ended) return;
  ended = false;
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
