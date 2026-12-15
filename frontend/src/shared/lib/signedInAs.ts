/**
 * Who this tab is logged in as, outside React (F408-1): what a tab keeps in storage for a person (a chat draft, a
 * reply quote) is keyed by them, as SD-4 keys its own (clubroom:u:<id>:…), so the next person on this browser never
 * finds it. followSessionAcrossTabs keeps it current from ["me"]; undefined until that has loaded.
 */
let who: string | null | undefined;

export const signedInAs = (): string | null | undefined => who;
/** Run when this tab stops being someone (A → nobody, or A → B): what's held in memory for them goes (#1188). */
const leaving = new Set<() => void>();
export function onPersonLeft(run: () => void): () => void {
  leaving.add(run);
  return () => { leaving.delete(run); };
}

export function setSignedInAs(next: string | null | undefined) {
  const was = who;
  who = next;
  if (was && next !== was) leaving.forEach((run) => run());
}

/** "clubroom:u:<id>:<name>" for the person logged in here; null when nobody is (or not known yet): keep nothing. */
export function personalKey(name: string): string | null {
  return who ? `clubroom:u:${who}:${name}` : null;   // rtl-ok: a storage key
}

/** F408-3: set by a tab that reloads because another tab logged out; the login page says so once. */
export const LOGGED_OUT_ELSEWHERE = "clubroom:logged-out-elsewhere";
