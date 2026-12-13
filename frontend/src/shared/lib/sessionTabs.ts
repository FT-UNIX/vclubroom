import type { QueryClient } from "@tanstack/react-query";

const CHANNEL = "clubroom-session";
const STORAGE_KEY = "clubroom-session";

/** Who a tab is logged in as: a user id, or nobody. */
type Who = string | null;

/**
 * #1083 (LU-1): every tab of this browser follows the one session cookie. A tab announces who it's logged in as
 * whenever that changes (a login, a logout, a 401, a fresh page after Login with 42), on a BroadcastChannel with a
 * storage event as the fallback. A tab that hears of someone else, or whose own ["me"] turns into another person
 * underneath, clears its caches and reloads: the page then comes back as the login page or as the new person, with a
 * new live connection, and never shows the first person's data or sends as the second. Returns the cleanup.
 */
export function followSessionAcrossTabs(client: QueryClient, reload: () => void = () => window.location.reload()): () => void {
  const idOf = (): Who | undefined => {
    const me = client.getQueryData<{ id?: string } | null>(["me"]);
    return me === undefined ? undefined : me?.id ?? null;
  };
  let current = idOf();
  let leaving = false;
  const leave = () => {
    if (leaving) return;
    leaving = true;
    client.clear();
    reload();
  };
  const heard = (who: Who) => {
    if (current !== undefined && who !== current) leave();
  };

  const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(CHANNEL) : null;
  const announce = (who: Who) => {
    channel?.postMessage(who);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ who, at: Date.now() }));   // `at`: a storage event every time
    } catch {
      // storage refused (private mode, full): the channel alone
    }
  };
  const onMessage = (event: MessageEvent) => heard(event.data as Who);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY || !event.newValue) return;
    try {
      heard((JSON.parse(event.newValue) as { who: Who }).who);
    } catch {
      // not ours
    }
  };
  channel?.addEventListener("message", onMessage);
  window.addEventListener("storage", onStorage);

  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (event.query.queryKey.length !== 1 || event.query.queryKey[0] !== "me") return;
    const next = idOf();
    if (next === undefined || next === current || leaving) return;
    const swapped = typeof current === "string" && typeof next === "string";
    current = next;
    announce(next);
    if (swapped) leave();                          // another person underneath this tab: none of the first one's data stays
  });
  if (current !== undefined) announce(current);    // a page loaded as someone (e.g. back from Login with 42) tells the rest

  return () => {
    unsubscribe();
    channel?.removeEventListener("message", onMessage);
    channel?.close();
    window.removeEventListener("storage", onStorage);
  };
}
