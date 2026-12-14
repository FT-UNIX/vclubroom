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
 * "Request a revival" on an archived club (D-14): a motivation for the admins. If they approve, the club starts a
 * new era with you as its owner; its history stays as it is.
 */
export function RevivalDialog({ club }: { club: Club }) {
  const [open, setOpen] = useState(false);
  const [motivation, setMotivation] = useState("");
  const [long, setLong] = useState(false);                 // FM-1: tried to send a text over the limit
  const request = useRequestRevival(club.id!);

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (!next) setMotivation("");
  }
  // PT-33 (#1638): the motivation isn't lost without asking
  const guard = useDiscardGuard({ changed: motivation.trim() !== "", line: `What you wrote about reviving ${isolate(club.name ?? "this club")} will be lost.`,
    close: () => onOpenChange(false) });

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (textLength(motivation.trim()) > 2000) { setLong(true); document.getElementById("revival-motivation")?.focus(); return; }   // FM-1
    request.mutate(motivation.trim(), {
      onSuccess: () => {
        toast.success("Request sent. You will be notified when an admin decides.");
        onOpenChange(false);
      },
      onError: (error) => (error instanceof ApiError && error.code === "REVIVAL_ALREADY_REQUESTED"
        ? toast.error("You already asked to revive this club. An admin will answer soon.")
        : toastError(error, "ask to revive the club")),
    });
  }

  return (
    <>
      <Button variant="outline" size="sm" className="mt-2" onClick={() => setOpen(true)}>Request a revival</Button>
      <Dialog open={open} onOpenChange={guard.onOpenChange}>
        <DialogContent>
          <form onSubmit={onSubmit} className="space-y-4">
            <DialogHeader>
              <DialogTitle>Revive <bdi>{club.name}</bdi>?</DialogTitle>
              <DialogDescription>
                If an admin agrees, the club starts era {(club.currentEra ?? 1) + 1} with you as its owner. Everything from
                earlier eras stays readable, as history.
              </DialogDescription>
            </DialogHeader>
            <Field>
              <FieldLabel htmlFor="revival-motivation">Why bring it back?</FieldLabel>
              <Textarea id="revival-motivation" rows={5} value={motivation}
                onChange={(event) => setMotivation(event.target.value)}
                aria-invalid={(long && textLength(motivation.trim()) > 2000) || undefined} aria-describedby={long && textLength(motivation.trim()) > 2000 ? "revival-motivation-count revival-motivation-error" : "revival-motivation-count"} />
              <CharacterCount id="revival-motivation-count" length={textLength(motivation.trim())} limit={2000} />
              {long && textLength(motivation.trim()) > 2000 && <span id="revival-motivation-error" className="text-xs font-medium text-destructive-ink">{overLimitError(textLength(motivation.trim()), 2000)}</span>}
              <FieldDescription>Who is with you, and what you plan to do. The admins read this.</FieldDescription>
            </Field>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={guard.requestClose}>Cancel</Button>
              <Button type="submit" disabled={!motivation.trim() || request.isPending}>Send request</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {guard.confirm}
    </>
  );
}
