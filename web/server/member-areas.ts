/**
 * The first path segment of every page in app/(member) (member-areas.test.ts checks the list against the folders).
 * proxy.ts sends visitors without a session cookie from these straight to the login page with a 307, before any of
 * the page is rendered. With a session cookie, (member)/layout.tsx asks the API whether it's still valid.
 */
export const MEMBER_AREAS = ["admin", "c", "calendar", "community", "events", "feed", "messages", "notifications", "oauth", "people", "posts", "settings", "support", "u"];

/** The session cookie of the Java backend's Spring Session. */
export const SESSION_COOKIE = "SESSION";
/** The Rust backend's session cookie (#597 C1): a converted login holds only this one. */
export const HOST_SESSION_COOKIE = "__Host-vc_session";

/** Whether the request carries a session cookie of either backend (the code review of #1541). */
export function hasSessionCookie(cookies: { has: (name: string) => boolean }): boolean {
  return cookies.has(SESSION_COOKIE) || cookies.has(HOST_SESSION_COOKIE);
}

export function isMemberPath(pathname: string): boolean {
  const first = pathname.split("/")[1] ?? "";
  return MEMBER_AREAS.includes(first);
}
