/**
 * #1400 (SD-9): this tab's login started from an admin's emailed sign-in link, so the code step words its timeout for
 * the link ("Open the link from your email again"). Set when /sign-in-link hands over to the next page (a full load,
 * hence sessionStorage, per tab), cleared when the login finishes or a password login starts. Ten minutes at most: the
 * code step waits five.
 */
const KEY = "clubroom:login-via-link";
const FOR_MS = 10 * 60 * 1000;

export function markLoginViaLink() {
  try { sessionStorage.setItem(KEY, String(Date.now())); } catch { /* no storage: the plain words */ }
}

export function loginViaLink(): boolean {
  try {
    const at = Number(sessionStorage.getItem(KEY));
    return !!at && Date.now() - at < FOR_MS;
  } catch {
    return false;
  }
}

export function clearLoginViaLink() {
  try { sessionStorage.removeItem(KEY); } catch { /* nothing to clear */ }
}
