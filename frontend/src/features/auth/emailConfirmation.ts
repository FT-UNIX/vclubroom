/** Remembers, for Overview's Confirm your email step, that this install couldn't send the link (FR-E1, #1338). */
export const EMAIL_NOT_SENT_KEY = ["admin-setup", "email-not-sent"] as const;

/** AE-1, point 3: admins can fix the mail settings; members are never told about them. */
export function notSentLine(admin: boolean) {
  return admin ? "We couldn't send the link. Check the mail settings, then send it again." : "We couldn't send the link right now. Try again in a few minutes.";
}
