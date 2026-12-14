/**
 * #1486 (privacy): the page a help request says it came from, without what makes the address a key. Only the path
 * and the query keys that say where on a page (tab, q) are kept; an invite's token in the path becomes "…". So
 * /invite/{token}, /reset-password?token= and /sign-in-link?token= never reach the tracker with a working secret, nor
 * does anything after a # (tokens). The server cleans it the same way.
 */
const KEPT_KEYS = ["tab", "q"];
const SECRET_SEGMENT = /^(\/invite)\/[^/]+/;

export function pageForReport(pathname: string, search = ""): string {
  const path = pathname.replace(SECRET_SEGMENT, "$1/…");
  const given = new URLSearchParams(search);
  const kept = new URLSearchParams();
  for (const key of KEPT_KEYS) for (const value of given.getAll(key)) kept.append(key, value);
  const query = kept.toString();
  return query ? `${path}?${query}` : path;
}

/** The current page, cleaned; none outside a browser. */
export const currentPageForReport = (): string | undefined =>
  typeof window === "undefined" ? undefined : pageForReport(window.location.pathname, window.location.search);
