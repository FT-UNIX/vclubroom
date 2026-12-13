import { useId, useState, type ReactNode } from "react";
import { Button } from "@/shared/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/shared/ui/dialog";
import { Textarea } from "@/shared/ui/textarea";
import { failureLine } from "@/shared/api/errors";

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
};

/** U-21: the reason that goes in the audit log, which only admins read. */
export const AUDIT_REASON: ConfirmReason = {
  label: "Reason", hint: "Only admins see it, in the audit log.", required: true, placeholder: "Why?",
};

/**
 * "Are you sure?" for something irreversible or high-impact (E57-S03, AUDIT P-4). Something reversible gets an Undo
 * toast instead (`useUndoable`). The dialog stays open while confirm runs, with the busy label on its button, closes when
 * it succeeds, and shows the error inside itself otherwise, so the toast isn't hidden behind the modal.
 */
export function ConfirmDialog({
  open, title, description, confirmLabel, action, busyLabel = "Working…", cancelLabel = "Cancel", tone = "danger",
  onConfirm, onClose, reason, withReason = false, children, validate,
}: {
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
  /** More content between the description and the buttons. */
  children?: ReactNode;
  /** Checks the content first; false stops quietly, the content showing its own error at its field. */
  validate?: () => boolean;
}) {
  const asked = reason ?? (withReason ? AUDIT_REASON : undefined);
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);              // confirmed without a required reason
  const id = useId();

  function close() {
    if (busy) return;
    setText("");
    setError(null);
    setMissing(false);
    onClose();
  }

  async function confirm() {
    if (validate && !validate()) return;
    if (asked?.required && !text.trim()) {
      setMissing(true);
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
      setError(failureLine(e, action) || `Couldn't ${action}. Try again.`);   // #1348: never the error's own text
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) close(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {children}
        {asked && (
          <div className="grid gap-1.5 text-sm">
            <label htmlFor={`${id}-reason`} className="font-medium">{asked.label}{asked.required && " (required)"}</label>
            <Textarea id={`${id}-reason`} rows={3} maxLength={300} placeholder={asked.placeholder} value={text}
                      onChange={(e) => { setText(e.target.value); if (e.target.value.trim()) setMissing(false); }}
                      aria-invalid={missing || undefined} aria-required={asked.required || undefined}
                      aria-describedby={[missing && `${id}-missing`, asked.hint && `${id}-hint`].filter(Boolean).join(" ") || undefined} />
            {missing && <span id={`${id}-missing`} className="text-xs font-medium text-destructive-ink">Write a reason first.</span>}
            {asked.hint && <span id={`${id}-hint`} className="text-xs text-muted-foreground">{asked.hint}</span>}
          </div>
        )}
        {error && <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive-ink">{error}</p>}
        <DialogFooter>
          {/* AX-2 (#1146, R3B-34): busy, not disabled, so focus stays on the pressed button and its label is heard */}
          <Button variant="ghost" busy={busy} onClick={close}>{cancelLabel}</Button>
          <Button variant={tone === "danger" ? "destructive" : "default"} busy={busy} onClick={() => void confirm()}>
            {busy ? busyLabel : confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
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
