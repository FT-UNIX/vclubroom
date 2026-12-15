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
/** What a proof-carrying action sends along: the account's password and, with two-factor on, a code (#1188). */
export type Proof = { password?: string; code?: string };
type Ask = {
  resolve: (ok: boolean) => void;
  resume?: ConfirmResume;
  /** Proof mode (withProof): the dialog runs this with what it collected, instead of confirming on its own. */
  attempt?: (proof: Proof) => Promise<void>;
  /** Proof mode: whether the dialog asks for a two-factor code too. */
  code?: boolean;
  /** Proof mode: the action failed for another reason; the dialog closes and the caller gets the error. */
  fail?: (error: unknown) => void;
  /** SS-2: the action's own question as the title ("Turn off two-factor login?"), instead of "Confirm it's you". */
  title?: string;
  /** SS-2: what the action does, said before what the dialog asks for ("Your old codes stop working."). */
  consequence?: string;
};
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

export const needsProof = (error: unknown) => error instanceof ApiError && error.code === "PROOF_REQUIRED";

/**
 * #1188 (SD-2b): an action whose request carries its own proof (two-factor's turn on, turn off and new recovery codes).
 * "Confirm it's you" collects what the account has (its password, or a 42 login) and, with `code`, a two-factor
 * code, then runs the action with it; a wrong password or code is said in the dialog, which stays. `askFirst` opens
 * it straight away; otherwise the action runs with `first` and the dialog opens only on PROOF_REQUIRED (never shown
 * as an error, failure-copy.md). Cancelling rejects with ConfirmCancelled.
 */
export async function withProof<T>(run: (proof: Proof) => Promise<T>,
                                   { code = false, askFirst = false, first = {}, resume, title, consequence }: {
                                     code?: boolean; askFirst?: boolean; first?: Proof; resume?: ConfirmResume;
                                     title?: string; consequence?: string;
                                   } = {}): Promise<T> {
  if (!askFirst) {
    try {
      return await run(first);
    } catch (error) {
      if (!needsProof(error) && !needsConfirm(error)) throw error;
    }
  }
  let result: T | undefined;
  asking?.resolve(false);                         // one prompt at a time: an older one is given up
  const ok = await new Promise<boolean>((resolve, reject) => {
    asking = {
      resolve, resume, code, title, consequence,
      attempt: async (proof) => { result = await run(proof); },
      fail: (error) => { asking = null; changed(); reject(error); },
    };
    changed();
  });
  if (!ok) throw new ConfirmCancelled();
  return result as T;
}
