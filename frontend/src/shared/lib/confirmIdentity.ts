import { ApiError, ConfirmCancelled } from "@/shared/api/errors";

/**
 * SD-2 / SD-2b (#1188): sensitive actions (a personal token, the calendar feed link, logging out other devices) ask
 * "Confirm it's you" when the session's last login or confirmation is over 10 minutes old: the server answers 403
 * SIGN_IN_AGAIN. `confirmed(run)` then opens the one prompt (ConfirmIdentityDialog, in the shell) and, once confirmed,
 * runs the action again. Cancelling rejects with ConfirmCancelled, which every failure helper keeps silent (FC2-7).
 *
 * `resume` names the form that asked and what was typed in it: a 42-only account confirms by logging in with 42, which
 * leaves the page, and the form reopens with those values on the way back (useConfirmResume in features/auth).
 * `section` is the id of the part of the page the form is in: the way back lands there, not at the top (SI-1).
 */
export type ConfirmResume = { form: string; action: string; values?: unknown; section?: string };
type Ask = { resolve: (ok: boolean) => void; resume?: ConfirmResume };
let asking: Ask | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

export function subscribeConfirm(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const confirmAsked = () => asking;

/** The prompt's answer: confirmed (run again) or cancelled. */
export function answerConfirm(ok: boolean) {
  const current = asking;
  asking = null;
  changed();
  current?.resolve(ok);
}

export const needsConfirm = (error: unknown) => error instanceof ApiError && error.status === 403 && error.code === "SIGN_IN_AGAIN";

export async function confirmed<T>(run: () => Promise<T>, resume?: ConfirmResume): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!needsConfirm(error)) throw error;
    asking?.resolve(false);                       // one prompt at a time: an older one is given up
    const ok = await new Promise<boolean>((resolve) => { asking = { resolve, resume }; changed(); });
    if (!ok) throw new ConfirmCancelled();
    return run();
  }
}
