import { CrownIcon } from "lucide-react";
import { Link } from "@/shared/navigation";
import { toast } from "sonner";
import { formatDate } from "@/shared/lib/dates";
import { Button } from "@/shared/ui/button";
import { useUndoable } from "@/shared/ui/useUndoable";
import { type OwnershipInvitation, useAnswerInvitation, useMyInvitations } from "./api";
import { toastError } from "@/shared/ui/toastError";
import { isolate, personName } from "@/shared/lib/bidi";

/**
 * My pending ownership invitations, above every page until answered (the inbox of E13-S01).
 * E12 also sends a notification; this stays the place to answer. Loaded only when there is one (OwnershipInvitations).
 */
export function OwnershipInvitationsList() {
  // load-state: a strip shown only when something waits
  const { data: invitations = [] } = useMyInvitations();
  // One mutation for the list: it stays mounted while the answered invitation disappears, so the toast still runs.
  const answer = useAnswerInvitation();
  const undo = useUndoable();                                   // E57-S03: declining offers Undo
  const shown = invitations.filter((invitation) => !undo.isHidden(invitation.id ?? ""));
  if (shown.length === 0) return null;

  // R7F-17: focus never drops to the page: the next invitation, else the page's heading
  function focusAfter(invitation: OwnershipInvitation) {
    const next = shown.find((other) => other.id !== invitation.id);
    requestAnimationFrame(() => {
      const target = (next && document.getElementById(`ownership-invitation-${next.id}`))
        ?? document.querySelector<HTMLElement>("main h1");
      if (target && !target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
      target?.focus();
    });
  }

  function respond(invitation: OwnershipInvitation, accept: boolean) {
    if (answer.isPending) return;                              // aria-disabled, so it keeps focus while answering
    if (!accept) {
      undo.run(invitation.id ?? "", { action: "decline the invitation",
        message: "Invitation declined.", commit: () => answer.mutateAsync({ invitation, accept: false }),
      });
      focusAfter(invitation);
      return;
    }
    answer.mutate({ invitation, accept }, {
      onSuccess: () => {
        toast.success(`Invitation accepted. You ${invitation.transfer ? "own" : "co-own"} ${isolate(invitation.clubName)}.`);
        focusAfter(invitation);
      },
      onError: (error) => toastError(error, "answer the invitation"),          // e.g. INVITATION_EXPIRED
    });
  }

  return (
    <section aria-labelledby="ownership-invitations-title" className="mb-6">
    <h2 id="ownership-invitations-title" className="sr-only">Waiting on you</h2>
    <ul aria-label="Ownership invitations" className="space-y-2">
      {shown.map((invitation) => (
        <li key={invitation.id} id={`ownership-invitation-${invitation.id}`} tabIndex={-1}
            className="flex flex-wrap items-center gap-3 rounded-xl border border-primary/30 bg-primary/5 p-3 text-sm outline-hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring">
          <CrownIcon className="size-4 shrink-0 text-primary" aria-hidden="true" />
          {/* OW-5 (NT-11): who, what and until when, in the notice's words */}
          <p className="min-w-0 flex-1">
            <span className="font-medium">{inviter(invitation)}</span>
            {invitation.transfer ? " invited you to take over " : " invited you to co-own "}
            <Link to={`/c/${invitation.clubSlug}`} className="font-medium underline-offset-4 hover:underline">{isolate(invitation.clubName)}</Link>
            {"."}
            {invitation.transfer && ` ${inviter(invitation)} steps down when you accept.`}
            {invitation.expiresAt && <span className="block text-muted-foreground">Answer by {formatDate(invitation.expiresAt)}.</span>}
          </p>
          <div className="flex gap-2">
            <Button size="sm" aria-disabled={answer.isPending || undefined} onClick={() => respond(invitation, true)}
                    aria-label={`Accept: ${invitation.transfer ? "take over" : "co-own"} ${isolate(invitation.clubName)}`}>Accept</Button>
            <Button size="sm" variant="ghost" aria-disabled={answer.isPending || undefined} onClick={() => respond(invitation, false)}
                    aria-label={`No thanks to ${invitation.transfer ? "taking over" : "co-owning"} ${isolate(invitation.clubName)}`}>No thanks</Button>
          </div>
        </li>
      ))}
    </ul>
    </section>
  );
}

/** "Ana": who sent it, isolated (PT-8); "An owner" when that account is gone. */
function inviter(invitation: { invitedBy?: { displayName?: string; login?: string } | null }): string {
  return invitation.invitedBy ? personName(invitation.invitedBy) : "An owner";
}
