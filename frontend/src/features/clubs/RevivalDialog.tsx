import { useState } from "react";
import { toast } from "sonner";
import { ApiError } from "@/shared/api/errors";
import { Button } from "@/shared/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/shared/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/shared/ui/field";
import { Textarea } from "@/shared/ui/textarea";
import { type Club, useRequestRevival } from "./api";
import { CharacterCount, overLimitError, textLength } from "@/shared/ui/CharacterCount";
import { toastError } from "@/shared/ui/toastError";
import { useDiscardGuard } from "@/shared/ui/discardGuard";
import { isolate } from "@/shared/lib/bidi";

/**
 * "Ask to revive…" on an archived club (D-14): a motivation for the admins. If they approve, the club starts a
 * new era with you as its owner; its history stays as it is. Loaded on the first press (LazyRevivalDialog, #1556).
 */
export function RevivalForm({ club, open, onClose }: { club: Club; open: boolean; onClose: () => void }) {
  const [motivation, setMotivation] = useState("");
  const [long, setLong] = useState(false);
  const [missing, setMissing] = useState(false);                 // FM-1: tried to send a text over the limit
  const request = useRequestRevival(club.id!);

  function onOpenChange(next: boolean) {
    if (next) return;
    setMotivation("");
    onClose();
  }
  // PT-33 (#1638): the motivation isn't lost without asking
  const guard = useDiscardGuard({ changed: motivation.trim() !== "", line: `What you wrote about reviving ${isolate(club.name ?? "this club")} will be lost.`,
    close: () => onOpenChange(false) });

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (request.isPending) return;
    // #1702 (PT-30): an empty motivation is said at its field
    if (!motivation.trim()) { setMissing(true); document.getElementById("revival-motivation")?.focus(); return; }
    if (textLength(motivation.trim()) > 2000) { setLong(true); document.getElementById("revival-motivation")?.focus(); return; }   // FM-1
    request.mutate(motivation.trim(), {
      onSuccess: () => {
        toast.success("Request sent. You'll get a notice when an admin decides.");   // TO-3 (#1586)
        onOpenChange(false);
      },
      onError: (error) => (error instanceof ApiError && error.code === "REVIVAL_ALREADY_REQUESTED"
        ? toast.error("You already asked to revive this club. An admin will answer soon.")
        : toastError(error, "ask to revive the club")),
    });
  }

  return (
    <>
      <Dialog open={open} onOpenChange={guard.onOpenChange}>
        <DialogContent>
          <form onSubmit={onSubmit} className="space-y-4">
            <DialogHeader>
              <DialogTitle>Revive <bdi translate="no">{club.name}</bdi>?</DialogTitle>
              <DialogDescription>
                If an admin agrees, the club starts era {(club.currentEra ?? 1) + 1} with you as its owner. Everything from
                earlier eras stays readable, as history.
              </DialogDescription>
            </DialogHeader>
            <Field>
              <FieldLabel htmlFor="revival-motivation">Why bring it back?</FieldLabel>
              <Textarea id="revival-motivation" rows={5} value={motivation}
                onChange={(event) => { setMotivation(event.target.value); setMissing(false); }}
                aria-invalid={(long && textLength(motivation.trim()) > 2000) || missing || undefined} aria-describedby={missing ? "revival-motivation-missing" : long && textLength(motivation.trim()) > 2000 ? "revival-motivation-count revival-motivation-error" : "revival-motivation-count"} />
              {missing && <span id="revival-motivation-missing" className="text-xs font-medium text-destructive-ink">Tell the admins why you want to revive it.</span>}
              <CharacterCount id="revival-motivation-count" length={textLength(motivation.trim())} limit={2000} />
              {long && textLength(motivation.trim()) > 2000 && <span id="revival-motivation-error" className="text-xs font-medium text-destructive-ink">{overLimitError(textLength(motivation.trim()), 2000)}</span>}
              <FieldDescription>Who is with you, and what you plan to do. The admins read this.</FieldDescription>
            </Field>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={guard.requestClose}>Cancel</Button>
              <Button type="submit" busy={request.isPending}>Send request</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {guard.confirm}
    </>
  );
}
