import { type ReactNode, useRef, useState } from "react";
import { Button } from "./button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./dialog";

/**
 * PT-33 (#1638): typed input is never lost silently. A dialog with changes asks "Discard changes?" with a line naming
 * what goes, on Esc, Back, Close or its own Cancel; with no changes it closes at once. Clicking outside a form dialog
 * never closes it. The confirm's own Esc, Back and outside click mean Keep editing, which has the focus first.
 *
 * Every way the dialog closes by the person's choice goes through `requestClose` (its Cancel) or `onOpenChange` (the
 * Dialog's); a finished action closes it directly.
 */
export function useDiscardGuard({ changed, line, close, title = "Discard changes?" }: {
  /** Whether any field differs from how the dialog opened (whitespace-only edits don't count: see `differs`). */
  changed: boolean;
  /** What goes, e.g. "What you typed in this report will be lost." */
  line: string;
  /** Closes the dialog for real. */
  close: () => void;
  /** The question, where a place's spec has its own (New goal: "Discard this goal?"). */
  title?: string;
}): { requestClose: () => void; onOpenChange: (open: boolean, details?: { reason?: string }) => void; confirm: ReactNode } {
  const [asking, setAsking] = useState(false);
  const requestClose = () => { if (changed) setAsking(true); else close(); };
  return {
    requestClose,
    onOpenChange: (open, details) => {
      if (open) return;
      if (details?.reason === "outside-press") return;              // a form dialog never closes on an outside click
      requestClose();
    },
    confirm: (
      <DiscardConfirm open={asking} title={title} line={line} onKeep={() => setAsking(false)}
                      onDiscard={() => { setAsking(false); close(); }} />
    ),
  };
}

function DiscardConfirm({ open, title, line, onKeep, onDiscard }: { open: boolean; title: string; line: string; onKeep: () => void; onDiscard: () => void }) {
  const keep = useRef<HTMLButtonElement>(null);
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onKeep(); }}>
      <DialogContent showCloseButton={false} initialFocus={keep}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{line}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button ref={keep} variant="ghost" onClick={onKeep}>Keep editing</Button>
          <Button variant="destructive" onClick={onDiscard}>Discard</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Whether a form's values differ from how it opened, ignoring whitespace at the ends of text (PT-33). */
export function differs(now: unknown, before: unknown): boolean {
  return JSON.stringify(trimmed(now)) !== JSON.stringify(trimmed(before));
}

function trimmed(value: unknown): unknown {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) return value.map(trimmed);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, trimmed(v)]));
  }
  return value;
}
