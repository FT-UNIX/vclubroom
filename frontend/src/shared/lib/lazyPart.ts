import { noteStaleCode } from "./appUpdate";

/**
 * F465-2, F481-1/2: a part of a page whose code loads on first use (a dialog, a tab's room), and recovers when that load
 * fails, instead of throwing to the route's error page and losing the page someone was working in.
 * - Offline: it fails at once; the caller says so, and the next use tries again.
 * - Online, for a real use: it tries once more. If that fails too, the tab is probably older than the last deploy (its
 *   code files are gone): the update bar comes up (UP-1, "Clubroom was updated." with Reload, once) and the error is
 *   a StaleCode, so the caller can say it in those words. Nothing reloads by itself: the person chooses.
 * - A preload (a menu opening, a pointer on a button) tries once, quietly, and never raises the bar. After a failure it
 *   waits a little before trying again, so pointing around doesn't refetch each time.
 */
export class StaleCode extends Error {
  constructor(cause: unknown) {
    super("This tab's code is older than Clubroom's", { cause });
    this.name = "StaleCode";
  }
}

const PRELOAD_PAUSE_MS = 10_000;

export function lazyPart<T>(load: () => Promise<T>) {
  let value: T | undefined;
  let pending: Promise<T> | undefined;
  let failedAt = 0;
  const attempt = async (): Promise<T> => {
    try {
      return await load();
    } catch (first) {
      if (!navigator.onLine) throw first;
      try {
        return await load();
      } catch (error) {
        noteStaleCode();
        throw new StaleCode(error);
      }
    }
  };
  const start = (run: () => Promise<T>) => (pending ??= run().then((loaded) => (value = loaded), (error: unknown) => {
    pending = undefined;                                          // the next use tries again
    failedAt = Date.now();
    throw error;
  }));
  return {
    /** Loads it for a real use (or gives the loaded value); rejects when the load failed (a StaleCode after a deploy). */
    load: () => start(attempt),
    /** Warms it without waiting: one quiet try, never the update bar; errors wait for the real use. */
    preload: () => {
      if (value !== undefined || Date.now() - failedAt < PRELOAD_PAUSE_MS) return;
      void start(load).catch(() => {});
    },
    /** The loaded value, if it's there yet. */
    loaded: (): T | undefined => value,
  };
}

/** What to say when a part's code didn't come for another reason than a deploy: offline, or anything else. */
export const partFailedText = () =>
  navigator.onLine ? "Couldn't open this. Check your connection and try again." : "You're offline. Try again when you're back.";
