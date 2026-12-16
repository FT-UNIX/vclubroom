import { ApiError, failureText } from "@/shared/api/errors";

/** Remembers, for Overview's Confirm your email step, that this install couldn't send the link (FR-E1, #1338). */
export const EMAIL_NOT_SENT_KEY = ["admin-setup", "email-not-sent"] as const;

/**
 * AE-1, point 3: the admin setting up a new install (F445-2: me.adminSetup, not every admin) can fix the mail
 * settings; everyone else is never told about them.
 */
/**
 * #1771: resending failed. Only the mail not going out (MAIL_NOT_SENT) is about the mail settings; a rate limit,
 * offline or our side say so in failureText's words.
 */
const MAIL_CODES = ["MAIL_NOT_SENT", "MAIL_UNAVAILABLE"];     // Java's, and the name the tests used for it
export function resendFailedLine(error: unknown, settingUp: boolean): string {
  if (error instanceof ApiError && !MAIL_CODES.includes(error.code ?? "")) return failureText(error, { action: "send the link" }).text;
  if (!(error instanceof ApiError) && error != null) return failureText(error, { action: "send the link" }).text;
  return notSentLine(settingUp);
}

export function notSentLine(settingUp: boolean) {
  return settingUp ? "We couldn't send the link. Check the mail settings, then send it again." : "We couldn't send the link right now. Try again in a few minutes.";
}
