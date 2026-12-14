import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { toastError } from "@/shared/ui/toastError";
import { holdSend } from "@/shared/lib/heldSends";

/** How long Undo stays on offer (AUDIT P-4, DA-1): 10 s since #954 (PT-1), long enough to read the toast and reach it. Every Undo toast uses it. */
export const UNDO_MS = 10_000;

/**
 * Reversible destructive actions (E57-S03, AUDIT P-4): the thing hides at once, a toast offers Undo for 10 seconds
 * (paused while it's hovered or focused, WCAG 2.2.1), and the server call only happens when the toast goes, or at once
 * when the page or the tab is left. Undo just shows it again; a
 * failed call shows it again with the error. Nothing is asked first. A change of person in another tab drops what's
 * waiting, unsent (#1398).
 *
 * `run(key, { message, commit })` hides `key` (check it with `isHidden`). `commit` should resolve once the data no
 * longer has the thing (a mutation that waits for its refetch), so it doesn't flash back.
 */
export function useUndoable() {
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const pending = useRef(new Map<string, () => void>());

  useEffect(() => {
    const waiting = pending.current;
    const commitAll = () => { for (const commit of [...waiting.values()]) commit(); };
    // Closing or reloading the tab commits too: the API client sends with keepalive from pagehide on.
    window.addEventListener("pagehide", commitAll);
    return () => {                                             // leaving the page commits what's waiting
      window.removeEventListener("pagehide", commitAll);
      commitAll();
    };
  }, []);

  const show = useCallback((key: string) => setHidden((h) => {
    if (!h.has(key)) return h;
    const next = new Set(h);
    next.delete(key);
    return next;
  }), []);

  const run = useCallback((key: string, { message, action, commit, onCommitted, keepHidden = false, known }: {
    /** "Message deleted." */
    message: string;
    /** #1348: what the commit does, for a failure in our words: "delete the message". */
    action: string;
    commit: () => Promise<unknown>;
    /**
     * Stay hidden after the call, for things the server keeps as a placeholder ("Message deleted.") that the author
     * shouldn't see come back (DA-1: deleted things are gone).
     */
    keepHidden?: boolean;
    /** After the server call succeeded. */
    onCommitted?: () => void;
    /** Refusals in this action's own words (toastError's `known`), as BLOCK_OUTRANKED's "Carol Silva blocked them…". */
    known?: Record<string, string>;
  }) => {
    pending.current.get(key)?.();                              // the same thing again: settle the earlier one first
    setHidden((h) => new Set(h).add(key));
    let settled = false;
    let release = () => {};
    const settle = () => {
      if (settled) return false;
      settled = true;
      pending.current.delete(key);
      release();
      return true;
    };
    const doCommit = () => {
      if (!settle()) return;
      commit().then(
        () => { if (!keepHidden) show(key); onCommitted?.(); },
        (error: Error) => { show(key); toastError(error, action, { known }); },
      );
    };
    const shown = toast(message, {                             // neutral: deleting isn't a success
      duration: UNDO_MS,
      action: { label: "Undo", onClick: () => { if (settle()) show(key); } },
      onAutoClose: doCommit,
      onDismiss: doCommit,
    });
    // Committed early (the page left, or the same thing again): the toast goes too, so no Undo is left that can't undo (#1168)
    // (sonner always has dismiss; the many test mocks of toast() don't, hence the check)
    pending.current.set(key, () => { doCommit(); if (typeof toast.dismiss === "function") toast.dismiss(shown); });
    // #1398: another person now: forget it unsent (settled first, so the toast's dismiss doesn't send it)
    release = holdSend(() => { settle(); if (typeof toast.dismiss === "function") toast.dismiss(shown); });
  }, [show]);

  const isHidden = useCallback((key: string) => hidden.has(key), [hidden]);
  return { run, isHidden };
}
