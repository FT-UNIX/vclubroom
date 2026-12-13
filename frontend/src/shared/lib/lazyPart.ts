/**
 * F465-2: a part of a page whose code loads on first use (a dialog, a tab's room), and recovers when that load fails,
 * instead of throwing to the route's error page and losing the page someone was working in.
 * - Offline: it fails at once; the caller says so, and the next use tries again.
 * - Online: it tries once more. If that fails too, the tab is probably older than the last deploy (its chunk names
 *   are gone), so the page reloads once, keeping the URL. Only once per tab: a second failure is the caller's to say.
 */
const RELOADED = "clubroom:chunk-reload";

export function lazyPart<T>(load: () => Promise<T>) {
  let value: T | undefined;
  let pending: Promise<T> | undefined;
  const attempt = async (): Promise<T> => {
    try {
      return await load();
    } catch (first) {
      if (!navigator.onLine) throw first;
      try {
        return await load();
      } catch (error) {
        reloadOnce();
        throw error;
      }
    }
  };
  const start = () => (pending ??= attempt().then((loaded) => {
    value = loaded;
    try { sessionStorage.removeItem(RELOADED); } catch { /* no storage: nothing to clear */ }
    return loaded;
  }, (error: unknown) => {
    pending = undefined;                                          // the next use tries again
    throw error;
  }));
  return {
    /** Loads it (or gives the loaded value); rejects when the load failed. */
    load: start,
    /** Warms it without waiting (a menu opening, a pointer on the button); errors wait for the real use. */
    preload: () => void start().catch(() => {}),
    /** The loaded value, if it's there yet. */
    loaded: (): T | undefined => value,
  };
}

/** A stale deploy: reload once per tab, at the same URL. */
export function reloadOnce() {
  try {
    if (sessionStorage.getItem(RELOADED)) return;
    sessionStorage.setItem(RELOADED, "1");
  } catch {
    return;                                                       // no storage: no way to know we already did
  }
  window.location.reload();
}

/** What to say when a part's code didn't come: offline, or anything else. */
export const partFailedText = () =>
  navigator.onLine ? "Couldn't open this. Check your connection and try again." : "You're offline. Try again when you're back.";
