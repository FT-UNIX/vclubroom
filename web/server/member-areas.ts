/**
 * The first path segment of every page in app/(member) (member-areas.test.ts checks the list against the folders).
 * proxy.ts sends visitors without a session cookie from these straight to the login page with a 307, before any of
 * the page is rendered. With a session cookie, (member)/layout.tsx asks the API whether it's still valid.
 */
export const MEMBER_AREAS = ["admin", "c", "calendar", "community", "events", "feed", "invite", "messages", "notifications", "oauth", "people", "posts", "settings", "support", "u"];

/** The session cookie of the Java backend's Spring Session. */
export const SESSION_COOKIE = "SESSION";

export function isMemberPath(pathname: string): boolean {
  const first = pathname.split("/")[1] ?? "";
  return MEMBER_AREAS.includes(first);
}
