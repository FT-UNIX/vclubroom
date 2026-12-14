import type { QueryClient } from "@tanstack/react-query";
import { dropHeldSends } from "./heldSends";
import { LOGGED_OUT_ELSEWHERE, setSignedInAs } from "./signedInAs";

const CHANNEL = "clubroom-session";
const STORAGE_KEY = "clubroom-session";

/** Who a tab is logged in as, as the tabs tell each other: an opaque tag of the person (F408-4), or nobody. */
type Who = string | null;

/**
 * F408-4: what goes to the channel and to localStorage is a tag, not the user id: equal for the same person, so the
 * tabs agree, and meaningless on its own. Not a secret (any script on the page can ask the API who's logged in), just
 * nothing worth reading in storage.
 */
export function tagOf(id: string | null): Who {
  if (id === null) return null;
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;           // cyrb53
  for (let i = 0; i < id.length; i++) {
    const c = id.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/**
 * #1083 (LU-1): every tab of this browser follows the one session cookie. A tab announces who it's logged in as
 * whenever that changes (a login, a logout, a 401, a fresh page after Login with 42), on a BroadcastChannel with a
 * storage event as the fallback. A tab that hears of someone else, or whose own ["me"] turns into another person
 * underneath, clears its caches and reloads: the page then comes back as the login page or as the new person, with a
 * new live connection, and never shows the first person's data or sends as the second: what's held behind an Undo is
 * dropped first, or the reload's pagehide would send it with the new cookie (#1398). Returns the cleanup.
 */
export function followSessionAcrossTabs(client: QueryClient, reload: () => void = () => window.location.reload()): () => void {
  const idOf = (): Who | undefined => {
    const me = client.getQueryData<{ id?: string } | null>(["me"]);
    return me === undefined ? undefined : me?.id ?? null;
  };
  let current = idOf();
  setSignedInAs(current);
  let leaving = false;
  const leave = () => {
    if (leaving) return;
    leaving = true;
    dropHeldSends();
    client.clear();
    reload();
  };
  const heard = (who: Who) => {
    if (leaving || current === undefined || who === tagOf(current)) return;
    if (who === null) {                            // F408-3: the login page this tab reloads to says why, once
      try { sessionStorage.setItem(LOGGED_OUT_ELSEWHERE, "1"); } catch { /* it just doesn't say */ }
    }
    leave();
  };

  const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(CHANNEL) : null;
  const announce = (who: Who) => {
    channel?.postMessage(tagOf(who));
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ who: tagOf(who), at: Date.now() }));   // `at`: a storage event every time
    } catch {
      // storage refused (private mode, full): the channel alone
    }
  };
  const onMessage = (event: MessageEvent) => heard(event.data as Who);
  const heardIn = (value: string | null) => {
    if (!value) return;
    try {
      heard((JSON.parse(value) as { who: Who }).who);
    } catch {
      // not ours
    }
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) heardIn(event.newValue);
  };
  // F408-2: a frozen tab, or one back from the back-forward cache, heard nothing meanwhile: read what was last said,
  // and ask the server who this is
  const recheck = () => {
    if (leaving) return;
    try { heardIn(localStorage.getItem(STORAGE_KEY)); } catch { /* storage off: the server answers */ }
    if (!leaving && current !== undefined) void client.invalidateQueries({ queryKey: ["me"], exact: true });
  };
  const onVisible = () => { if (document.visibilityState === "visible") recheck(); };
  const onPageShow = (event: PageTransitionEvent) => { if (event.persisted) recheck(); };
  channel?.addEventListener("message", onMessage);
  window.addEventListener("storage", onStorage);
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("pageshow", onPageShow);

  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (event.query.queryKey.length !== 1 || event.query.queryKey[0] !== "me") return;
    const next = idOf();
    if (next === undefined || next === current || leaving) return;
    const swapped = typeof current === "string" && typeof next === "string";
    current = next;
    setSignedInAs(next);
    announce(next);
    if (swapped) leave();                          // another person underneath this tab: none of the first one's data stays
  });
  if (current !== undefined) announce(current);    // a page loaded as someone (e.g. back from Login with 42) tells the rest

  return () => {
    unsubscribe();
    channel?.removeEventListener("message", onMessage);
    channel?.close();
    window.removeEventListener("storage", onStorage);
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("pageshow", onPageShow);
  };
}
