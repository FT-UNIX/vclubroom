import { safeReturnTo } from "@/shared/lib/safeReturnTo";

const KEY = "returnTo";
/** FD-2 (#1195): the page someone came for survives failed attempts, for 30 minutes in this tab. */
const KEEP_FOR = 30 * 60_000;

/**
 * Login with 42 leaves the SPA (full-page redirect) and the backend always sends the user back to "/",
 * so the page to resume is kept in sessionStorage until PostLoginRedirect picks it up.
 */
export function rememberReturnTo(value: string | null, now = Date.now()): void {
  try { sessionStorage.setItem(KEY, JSON.stringify({ path: safeReturnTo(value), at: now })); } catch { /* storage off */ }
}

/** Signing in to an app (E20-S05) resumes on the backend's /oauth2/authorize: a full page load, not the router. */
export function resumesOnServer(path: string): boolean {
  return path.startsWith("/oauth2/authorize?");
}

/** The remembered page, if it's under 30 minutes old (null if none), left in place: a failed attempt keeps it. */
export function peekReturnTo(now = Date.now()): string | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as { path?: string; at?: number } | string | null;
    if (typeof saved === "string") return safeReturnTo(saved);          // from before FD-2
    if (!saved?.path || !saved.at || now - saved.at > KEEP_FOR) return null;
    return safeReturnTo(saved.path);
  } catch {
    const raw = sessionStorage.getItem(KEY);
    return raw ? safeReturnTo(raw) : null;
  }
}

/** Reads and forgets the remembered page (null if none, or older than 30 minutes): after a login that worked. */
export function takeReturnTo(now = Date.now()): string | null {
  const value = peekReturnTo(now);
  try { sessionStorage.removeItem(KEY); } catch { /* storage off */ }
  return value;
}
