/** Remembers, for Overview's Confirm your email step, that this install couldn't send the link (FR-E1, #1338). */
export const EMAIL_NOT_SENT_KEY = ["admin-setup", "email-not-sent"] as const;

/**
 * AE-1, point 3: the admin setting up a new install (F445-2: me.adminSetup, not every admin) can fix the mail
 * settings; everyone else is never told about them.
 */
export function notSentLine(settingUp: boolean) {
  return settingUp ? "We couldn't send the link. Check the mail settings, then send it again." : "We couldn't send the link right now. Try again in a few minutes.";
}
