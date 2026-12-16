/**
 * What went wrong with Log in with 42, in words, with the next step (FD-1, #1195), from the backend's /login?error=…
 * codes (and ?link-error=forty-two&reason=… from Settings). Permanent causes never offer only Try again: they point to
 * Can't log in?, with the reason chosen there.
 */
export type FortyTwoFailure = {
  line: string;
  /** Show Log in with 42 / Try again. */
  retry?: "again" | "ready";
  /** Show Can't log in?, with this reason chosen. */
  help?: "OTHER" | "NEW_FORTY_TWO_LOGIN";
  /** LG-2: the way in that still works is the password: focus it. */
  focusPassword?: boolean;
};

const FAILURES: Record<string, FortyTwoFailure> = {
  cancelled: { line: "You cancelled at 42. Log in with 42 again when you're ready.", retry: "ready" },
  expired: { line: "That login attempt expired. Try again.", retry: "again" },
  unavailable: { line: "42 isn't answering right now. Try again in a few minutes. If you've set a password, you can use it.", retry: "again" },
  // LG-2 (#1363): 42 refused our app (its secret or registration): nothing the person can retry or fix
  app_rejected: {
    line: "Log in with 42 isn't working right now. The problem is on our side and we're fixing it. If you've set a password, you can use it.",
    focusPassword: true,
  },
  rate_limited: { line: "Lots of people are logging in right now. Try again in a minute.", retry: "again" },
  // another_campus: no line of its own while U-191 is open; it reads as the general failure
  disabled: { line: "This account is disabled. If you think that's a mistake, tell us.", help: "OTHER" },
  // #1771 (FD-1, TA-1): never promises a merge
  linked_elsewhere: { line: "Your 42 login is already linked to another Clubroom account. Tell us and an admin will sort it out.", help: "OTHER" },
  // WQ-6: one sentence for both, the person can't tell them apart and the fix is the same
  login_taken: { line: "Your 42 login is already linked to another Clubroom account. Tell us and an admin will sort it out.", help: "OTHER" },
};
const FAILED: FortyTwoFailure = {
  line: "Logging in with 42 didn't work. Try again, or tell us if it keeps happening.", retry: "again", help: "NEW_FORTY_TWO_LOGIN",
};

export function fortyTwoFailure(code: string | null): FortyTwoFailure | null {
  if (code === null) return null;
  return FAILURES[code] ?? FAILED;
}

/**
 * LF-1 (#1363): Settings › Ways to log in, back from linking 42 (?link-error=forty-two&reason=…). No reason says the
 * neutral line, never that the login is linked elsewhere: only that real conflict says so (errors-offline: "42 linking
 * failures"). The other reasons read as Log in's.
 */
const LINK_FAILURES: Record<string, string> = {
  link_expired: "That took too long, so 42 isn't linked. Try again.",
  cancelled: "You cancelled at 42. Nothing changed.",
  unavailable: "42 isn't answering. Try again in a few minutes.",
};
const LINK_FAILED = "Linking 42 didn't work. Try again, or tell us if it keeps happening.";

export function fortyTwoLinkFailure(reason: string | null): string {
  if (!reason) return LINK_FAILED;
  return LINK_FAILURES[reason] ?? FAILURES[reason]?.line ?? LINK_FAILED;
}
