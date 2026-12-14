/**
 * #1565 (GA-8): ?intent=join joins at once only when our own Join button sent the person there, through the 42 login
 * and back, in this tab. A join link from anywhere else (a chat, a mail) asks first, so nobody is joined to a club by
 * a link they followed.
 */
const KEY = "vc-join-intent";
const VALID_MS = 30 * 60 * 1000;                              // a login that takes longer starts again with a question

/** Our Join button is about to send them to `path?intent=join` (now, or after logging in). */
export function rememberJoinIntent(path: string, now = Date.now()) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ path, at: now }));
  } catch {
    // storage off: the page asks instead, which is safe
  }
}

/** Whether our own button set the intent for this page; it's used up either way. */
export function takeJoinIntent(path: string, now = Date.now()): boolean {
  try {
    const raw = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    if (!raw) return false;
    const saved = JSON.parse(raw) as { path?: string; at?: number };
    return saved.path === path && typeof saved.at === "number" && now - saved.at < VALID_MS;
  } catch {
    return false;
  }
}
