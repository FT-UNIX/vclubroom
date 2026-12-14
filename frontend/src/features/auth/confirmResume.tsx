import { useState } from "react";
import type { ConfirmResume } from "@/shared/lib/confirmIdentity";
import { useMe } from "./useMe";

/**
 * SD-2b: a 42-only account confirms it's you by logging in with 42 again, which leaves the page. Before it goes, the
 * form that asked and what was typed in it are kept for this person (SD-3: clubroom:u:<id>:*, sessionStorage, so the
 * tab only), and on the way back that form reopens with them and says "You're confirmed. {Action} again to finish."
 * It never runs the action by itself. Read once: taking it clears it.
 */
const resumeKey = (userId: string) => `clubroom:u:${userId}:confirm-resume`;
const via42Key = (userId: string) => `clubroom:u:${userId}:confirm-42-at`;
/** The server counts a 42 login as fresh for 10 minutes. */
const FRESH_MS = 10 * 60_000;

export function keepForResume(userId: string, resume: ConfirmResume | undefined) {
  try {
    if (resume) sessionStorage.setItem(resumeKey(userId), JSON.stringify(resume));
    sessionStorage.setItem(via42Key(userId), String(Date.now()));
  } catch { /* storage off: the form comes back empty */ }
}

/** Whether this person left for 42 to confirm in the last 10 minutes: back now, the dialog asks only for the code. */
export function backFrom42(userId: string): boolean {
  try {
    const at = Number(sessionStorage.getItem(via42Key(userId)));
    return Number.isFinite(at) && at > 0 && Date.now() - at < FRESH_MS;
  } catch {
    return false;
  }
}

export function forget42(userId: string) {
  try { sessionStorage.removeItem(via42Key(userId)); } catch { /* nothing kept */ }
}

/** The kept values for `form`, once, with the note to show at it; null when nothing waits for this form. */
export function useConfirmResume<T>(form: string): { values: T | undefined; note: string } | null {
  const { data: me } = useMe();
  const [taken] = useState(() => {
    if (!me?.id) return null;
    try {
      const raw = sessionStorage.getItem(resumeKey(me.id));
      if (!raw) return null;
      const kept = JSON.parse(raw) as ConfirmResume;
      if (kept.form !== form) return null;
      sessionStorage.removeItem(resumeKey(me.id));
      return { values: kept.values as T | undefined, note: `You're confirmed. ${kept.action} again to finish.` };
    } catch {
      return null;
    }
  });
  return taken;
}

/** The polite note at a form that has no values to restore (a button that asked): "You're confirmed. … again to finish." */
export function ConfirmResumeNote({ form }: { form: string }) {
  const resumed = useConfirmResume(form);
  if (!resumed) return null;
  return <p role="status" className="text-sm">{resumed.note}</p>;
}
