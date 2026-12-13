/**
 * Who this tab is logged in as, outside React (F408-1): what a tab keeps in storage for a person (a chat draft, a
 * reply quote) is keyed by them, as SD-4 keys its own (clubroom:u:<id>:…), so the next person on this browser never
 * finds it. followSessionAcrossTabs keeps it current from ["me"]; undefined until that has loaded.
 */
let who: string | null | undefined;
/** SO-1 (#1359): the first answer this page had, the person it loaded as (null: logged out). */
let loadedAs: string | null | undefined;

export const signedInAs = (): string | null | undefined => who;
export const pageLoadedAs = (): string | null | undefined => loadedAs;
export function setSignedInAs(next: string | null | undefined) {
  who = next;
  if (loadedAs === undefined) loadedAs = next;
}
/** Tests only: a fresh page. */
export function resetSignedInAsForTests() { who = undefined; loadedAs = undefined; }

/** "clubroom:u:<id>:<name>" for the person logged in here; null when nobody is (or not known yet): keep nothing. */
export function personalKey(name: string): string | null {
  return who ? `clubroom:u:${who}:${name}` : null;
}

/** F408-3: set by a tab that reloads because another tab logged out; the login page says so once. */
export const LOGGED_OUT_ELSEWHERE = "clubroom:logged-out-elsewhere";
