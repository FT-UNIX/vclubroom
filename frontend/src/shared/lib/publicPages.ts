/** Where the web server takes a request to drop its cached public data (web/app/public-pages/refresh/route.ts). */
export const REFRESH_PATH = "/public-pages/refresh";
/** A header a cross-site form can't send, so only this app's own pages can ask (with the session the route checks). */
export const REFRESH_HEADER = "x-clubroom-refresh";

/**
 * After an edit that changes what visitors see (a club's profile or address, a club approved, archived or revived,
 * new community rules): the Next.js app serves the public pages from data it keeps for a minute (E43-S04), and this
 * asks it to fetch fresh data now. Fire and forget; the SPA (no Next.js app behind it) asks nothing.
 */
export function refreshPublicPages(): void {
  if (typeof window === "undefined" || !("next" in window)) return;
  void fetch(REFRESH_PATH, { method: "POST", credentials: "same-origin", headers: { [REFRESH_HEADER]: "1" } }).catch(() => {
    /* the data refreshes on its own within a minute */
  });
}
