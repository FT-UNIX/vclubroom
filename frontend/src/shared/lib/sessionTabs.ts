import type { QueryClient } from "@tanstack/react-query";
import { clearSessionEnded, isSessionEnded } from "./sessionEnded";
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

/** What another tab last said (or this one): a tag, null for nobody, undefined when nothing was said or storage is off. */
function lastAnnounced(): Who | undefined {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value ? (JSON.parse(value) as { who: Who }).who : undefined;
  } catch {
    return undefined;
  }
}

/**
 * R1236-1, R1236-2: this device's tabs last said someone was logged in (and nothing said they logged out), so an
 * installed app opening logged out had a login that ended, not a first visit. Read once, when the app loads: as soon
 * as /api/me answers "nobody", this tab announces it, and the device would forget.
 */
let rememberedAtLoad = false;
export function noteRememberedLogin() {
  rememberedAtLoad = !!lastAnnounced();
}
noteRememberedLogin();
export const rememberedLogin = () => rememberedAtLoad;

/**
 * EF-1 (#1136): the last person this tab knew, so a deploy's failed /api/me never looks like a logout. F432-1: only
 * what the shell shows (id, login, name, picture), never email or admin rights. #432 review: kept with the person's
 * tag and read only while the tabs last said that same person, so after another tab's login or logout a reload never
 * starts as the previous person.
 */
const KEPT = "clubroom.me";
export interface KeptMe { id: string; login?: string; displayName?: string; avatarUrl?: string }

export function keptMe(): KeptMe | undefined {
  try {
    const text = typeof sessionStorage === "undefined" ? null : sessionStorage.getItem(KEPT);
    const kept = text ? (JSON.parse(text) as { tag?: string; me?: KeptMe }) : null;
    return kept?.tag && kept.me?.id && kept.tag === tagOf(kept.me.id) && kept.tag === lastAnnounced() ? kept.me : undefined;
  } catch {
    return undefined;
  }
}

export function keepMe(me: { id?: string; login?: string; displayName?: string; avatarUrl?: string } | null) {
  try {
    if (!me?.id) { sessionStorage.removeItem(KEPT); return; }
    const { id, login, displayName, avatarUrl } = me;
    sessionStorage.setItem(KEPT, JSON.stringify({ tag: tagOf(id), me: { id, login, displayName, avatarUrl } }));
  } catch {
    // storage full or blocked: the tab just doesn't remember
  }
}

export const forgetKeptMe = () => keepMe(null);

/**
 * #1083 (LU-1): every tab of this browser follows the one session cookie. A tab announces who it's logged in as
 * whenever that changes (a login, a logout, a 401, a fresh page after Login with 42), on a BroadcastChannel with a
 * storage event as the fallback. A tab that hears of someone else, or whose own ["me"] turns into another person
 * underneath, clears its caches and reloads: the page then comes back as the login page or as the new person, with a
 * new live connection, and never shows the first person's data or sends as the second: what's held behind an Undo is
 * dropped first, or the reload's pagehide would send it with the new cookie (#1398). Returns the cleanup.
 */
/**
 * #1897: this tab is logging out by itself (endSessionHere), which takes it to the Log in page with "You've logged out."
 * Its follower stops there, so it never reloads over that (the reload won in the Next app, and the page came back as
 * the address's login redirect, without SD-3's line). Other tabs still follow, and leave as before.
 */
let leavingHere = false;
export function markLeavingHere() { leavingHere = true; }
/** For tests: a fresh tab. */
export function resetLeavingHereForTests() { leavingHere = false; }

export function followSessionAcrossTabs(client: QueryClient, reload: () => void = () => window.location.reload()): () => void {
  // #432 review: only the server's answer counts, never the kept guess (whose dataUpdatedAt is 0): a guess is never
  // announced, never signs the tab in for drafts, and never makes the other tabs reload
  const idOf = (): Who | undefined => {
    if (!client.getQueryState(["me"])?.dataUpdatedAt) return undefined;
    const me = client.getQueryData<{ id?: string } | null>(["me"]);
    return me === undefined ? undefined : me?.id ?? null;
  };
  let current = idOf();
  setSignedInAs(current);
  let leaving = false;
  const leave = () => {
    if (leaving || leavingHere) return;
    leaving = true;
    forgetKeptMe();
    dropHeldSends();
    client.clear();
    reload();
  };
  const heard = (who: Who) => {
    if (leaving || leavingHere) return;
    if (current === undefined) {
      // still on the kept guess (or nothing): someone else, or nobody, means it isn't this tab's person any more
      const guess = client.getQueryData<{ id?: string } | null>(["me"]);
      if (guess?.id && who !== tagOf(guess.id)) leave();
      else if (who !== lastAnnounced()) forgetKeptMe();
      return;
    }
    if (who === tagOf(current)) {
      // EF-1c (#1582): this tab's session had ended and the same person logged in again elsewhere (the new tab): carry
      // on with the page as it is, typed text and all
      if (isSessionEnded()) { clearSessionEnded(); void client.invalidateQueries(); }
      return;
    }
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
  // #1897: only a tag or null is a person; the logout's own {type: "logged-out"} on the same channel name
  // (sessionEnd.ts) isn't, and read as "someone else" it made this tab reload over its own logout
  const onMessage = (event: MessageEvent) => { if (typeof event.data === "string" || event.data === null) heard(event.data); };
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
