import { isStaleCodeError } from "./appUpdate";

/**
 * A file that didn't load: stale after a deploy, or the network (offline, a dropped connection). Its own tiny module
 * (#1699 review): the Next app's root error page needs it without the toasts and components around it.
 */
export function isLoadFailure(error: unknown): boolean {
  return isStaleCodeError(error)
    || (error instanceof Error && /Failed to fetch|NetworkError|Load failed|Unable to fetch|network error/i.test(String(error)));
}

/** PT-9: how long after the connection comes back an offline page tries again by itself. */
export const BACK_ONLINE_RETRY_MS = 1000;
