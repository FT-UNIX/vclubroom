import { ApiError } from "@/shared/api/errors";

/**
 * SD-2 (#1188): sensitive actions (a personal token, the calendar feed link, logging out other devices) ask "Confirm
 * it's you" when the session's last sign-in or confirmation is over 10 minutes old: the server answers 403
 * SIGN_IN_AGAIN. `confirmed(run)` then opens the prompt (ConfirmIdentityDialog, in the shell) and, once confirmed,
 * runs the action again. Cancelling gives back the original error.
 */
type Ask = { resolve: (ok: boolean) => void };
let asking: Ask | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

export function subscribeConfirm(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const confirmAsked = () => asking;

/** The prompt's answer: confirmed (retry) or cancelled. */
export function answerConfirm(ok: boolean) {
  const current = asking;
  asking = null;
  changed();
  current?.resolve(ok);
}

export const needsConfirm = (error: unknown) => error instanceof ApiError && error.status === 403 && error.code === "SIGN_IN_AGAIN";

export async function confirmed<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!needsConfirm(error)) throw error;
    asking?.resolve(false);                       // one prompt at a time: an older one is given up
    const ok = await new Promise<boolean>((resolve) => { asking = { resolve }; changed(); });
    if (!ok) throw error;
    return run();
  }
}
