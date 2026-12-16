import { useId, useState, type ReactNode } from "react";
import { Button } from "@/shared/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/shared/ui/dialog";
import { CharacterCount, counterShown, overLimitError, textLength } from "@/shared/ui/CharacterCount";
import { Textarea } from "@/shared/ui/textarea";
import { ConfirmCancelled, failureLine } from "@/shared/api/errors";
import { useDiscardGuard } from "./discardGuard";

/**
 * A reason the dialog asks for. A required one gets "(required)" after its label; confirming without it marks the
 * field, not the dialog.
 */
export type ConfirmReason = {
  /** "Reason"; "(required)" is added for a required one. */
  label: string;
  /** A line under the field: who sees the reason. */
  hint?: string;
  required?: boolean;
  placeholder?: string;
  /** PT-31: the most characters it takes (500 unless said); past it, the counter turns red and confirming says so. */
  limit?: number;
};

/** F384-2: what an empty required reason says, in the dialog and in forms that ask one themselves. */
export const REASON_MISSING = "Add a reason. It goes in the audit log.";   // #496: the shared line

/** U-21: the reason that goes in the audit log, which only admins read. */
export const AUDIT_REASON: ConfirmReason = {
  label: "Reason", hint: "Only admins see it, in the Audit log.", required: true, placeholder: "Why?",
};

/**
 * "Are you sure?" for something irreversible or high-impact (E57-S03, AUDIT P-4). Something reversible gets an Undo
 * toast instead (`useUndoable`). The dialog stays open while confirm runs, with the busy label on its button, closes when
 * it succeeds, and shows the error inside itself otherwise, so the toast isn't hidden behind the modal.
 */
export function ConfirmDialog({
  changed = false, open, title, description, confirmLabel, action, busyLabel = "Working…", cancelLabel = "Cancel", tone = "danger",
  onConfirm, onClose, reason, withReason = false, children, validate, known, blocked, finalFocus, noConfirm = false, actions,
}: {
  /** #1856: while what's possible isn't known yet (or couldn't be read), only Cancel, so the same dialog stays open. */
  noConfirm?: boolean;
  /** #1856: another button beside them, such as Try again. */
  actions?: ReactNode;
  open: boolean;
  title: ReactNode;
  description: ReactNode;
  confirmLabel: string;
  /** #1348: what confirming does, for a failure in our words: "delete the role" → "Couldn't delete the role. Try again." */
  action: string;
  /** On the button while confirm runs: "Deleting…". */
  busyLabel?: string;
  cancelLabel?: string;
  /** danger for deleting, removing or anything that loses something; default for a harmless confirm. */
  tone?: "default" | "danger";
  onConfirm: (reason?: string) => Promise<unknown>;
  onClose: () => void;
  reason?: ConfirmReason;
  /** Shorthand for `reason={AUDIT_REASON}`. */
  withReason?: boolean;
  /**
   * Why it can't be done, known before any press (#1525: the only admin): said as the description, and the confirm
   * button stays focusable but does nothing (aria-disabled, PT-30).
   */
  blocked?: string;
  /** Where focus goes when it closes, when not back to what opened it (P1736-1: that's gone); null keeps the default. */
  finalFocus?: () => HTMLElement | null;
  /** Error codes said in this confirm's own words (failureText's `known`), as LAST_ADMIN's "Rui is Clubroom's only admin…". */
  known?: Record<string, string>;
  /** More content between the description and the buttons. */
  children?: ReactNode;
  /** Checks the content first; false stops quietly, the content showing its own error at its field. */
  validate?: () => boolean;
  /** PT-33 (#1638): the content (`children`) holds input that changed: closing asks "Discard changes?" first. */
  changed?: boolean;
}) {
  const asked = reason ?? (withReason ? AUDIT_REASON : undefined);
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);              // confirmed without a required reason
  const [tooLong, setTooLong] = useState<string | null>(null);
  const limit = asked?.limit ?? 500;
  const id = useId();

  function close() {
    if (busy) return;
    setText("");
    setError(null);
    setMissing(false);
    setTooLong(null);
    onClose();
  }

  async function confirm() {
    if (blocked) return;
    if (validate && !validate()) return;
    if (asked?.required && !text.trim()) {
      setMissing(true);
      document.getElementById(`${id}-reason`)?.focus();
      return;
    }
    const over = asked ? overLimitError(textLength(text.trim()), limit) : null;
    if (over) {
      setTooLong(over);
      document.getElementById(`${id}-reason`)?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onConfirm(asked ? text.trim() : undefined);
      setText("");
      setBusy(false);
      onClose();
    } catch (e) {
      if (e instanceof ConfirmCancelled) { setBusy(false); return; }   // FC2-7: "Confirm it's you" was cancelled; it stays
      setError(failureLine(e, action, known) || `Couldn't ${action}. Try again.`);   // #1348: never the error's own text
      setBusy(false);
    }
  }

  // PT-33 (#1638): a confirm closes on Esc and outside click, but a typed reason isn't dropped without asking
  const typed = changed || (!!asked && text.trim() !== "");
  const guard = useDiscardGuard({ changed: typed && !busy, line: "The reason you typed will be lost.", close });
  return (
    <>
    <Dialog open={open} onOpenChange={(next, details) => {
      if (next) return;
      if (details?.reason === "outside-press" && typed) return;                     // a typed reason: like a form
      guard.requestClose();
    }}>
      <DialogContent finalFocus={finalFocus && (() => finalFocus() ?? true)}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{blocked ?? description}</DialogDescription>
        </DialogHeader>
        {children}
        {asked && (
          <div className="grid gap-1.5 text-sm">
            <label htmlFor={`${id}-reason`} className="font-medium">{asked.label}{asked.required && " (required)"}</label>
            {/* PT-31: no hard cut, so a pasted reason isn't silently shortened; the counter and confirm say when it's too long */}
            <Textarea id={`${id}-reason`} rows={3} placeholder={asked.placeholder} value={text}
                      onChange={(e) => {
                        setText(e.target.value);
                        if (e.target.value.trim()) setMissing(false);
                        if (textLength(e.target.value.trim()) <= limit) setTooLong(null);
                      }}
                      aria-invalid={missing || !!tooLong || undefined} aria-required={asked.required || undefined}
                      aria-describedby={[missing && `${id}-missing`, tooLong && `${id}-long`, asked.hint && `${id}-hint`, counterShown(textLength(text.trim()), limit) && `${id}-count`]
                        .filter(Boolean).join(" ") || undefined} />
            {missing && <span id={`${id}-missing`} className="text-xs font-medium text-destructive-ink">{REASON_MISSING}</span>}
            {tooLong && <span id={`${id}-long`} className="text-xs font-medium text-destructive-ink">{tooLong}</span>}
            {/* Q-6: the counter and the check measure the same, the reason as sent (trimmed) */}
            <CharacterCount id={`${id}-count`} length={textLength(text.trim())} limit={limit} />
            {asked.hint && <span id={`${id}-hint`} className="text-xs text-muted-foreground">{asked.hint}</span>}
          </div>
        )}
        {error && <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive-ink">{error}</p>}
        <DialogFooter>
          {/* AX-2 (#1146, R3B-34): busy, not disabled, so focus stays on the pressed button and its label is heard */}
          <Button variant="ghost" busy={busy} onClick={() => { if (!busy) guard.requestClose(); }}>{cancelLabel}</Button>
          {actions}
          {!noConfirm && (
            <Button variant={tone === "danger" ? "destructive" : "default"} busy={busy} {...(blocked ? { "aria-disabled": true } : {})}
                    onClick={() => void confirm()}>
              {busy ? busyLabel : confirmLabel}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
    {guard.confirm}
    </>
  );
}

/**
 * The last non-null value, so a dialog that closes because its item became null keeps showing that item while it fades.
 */
export function useLastNonNull<T>(value: T | null): T | null {
  const [shown, setShown] = useState(value);
  if (value !== null && value !== shown) setShown(value);
  return value ?? shown;
}
