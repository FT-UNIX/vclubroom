import { useSyncExternalStore } from "react";

/**
 * PM-7 (E59-S11): People left Community on phones for Messages. Whoever had last used Community's People section
 * (E59-S03 kept it in sessionStorage) gets a one-time hint on Community, phones only, until they dismiss it, open People
 * from Messages, or 14 days pass. Removed with its flag in 1.6.0 (#735).
 */
const LAST_SECTION = "community-section";            // E59-S03's key: the Community tab's last section, a path
const HINT = "people-moved-hint";                    // when the hint started, or "done"
const DAYS_14 = 14 * 24 * 60 * 60 * 1000;
const listeners = new Set<() => void>();

function read(key: string, storage: () => Storage): string | null {
  try { return storage().getItem(key); } catch { return null; }   // private mode: no hint
}

/** Run once by the shell: a stored "last section = People" becomes the hint, and the old key goes. */
export function notePeopleMoved(now = Date.now()) {
  const last = read(LAST_SECTION, () => sessionStorage);
  if (last === null) return;
  try {
    sessionStorage.removeItem(LAST_SECTION);
    if (/^\/people(\/|$)/.test(last) && read(HINT, () => localStorage) === null) localStorage.setItem(HINT, String(now));
  } catch { /* private mode */ }
  listeners.forEach((listener) => listener());
}

/** The hint is done for good: dismissed, its Open People followed, or People opened from Messages (PM-3). */
export function forgetPeopleMovedHint() {
  try { localStorage.setItem(HINT, "done"); } catch { /* private mode */ }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Whether Community shows the hint now; false on the server, which has no storage. */
export function usePeopleMovedHint(now = Date.now()): boolean {
  const since = useSyncExternalStore(subscribe, () => read(HINT, () => localStorage), () => null);
  return since !== null && since !== "done" && now - Number(since) < DAYS_14;
}
