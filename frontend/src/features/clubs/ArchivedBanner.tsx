import { ArchiveIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { useMyMembership } from "@/features/membership";
import { useNavigate } from "@/shared/navigation";
import { formatDate } from "@/shared/lib/dates";
import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import type { Club } from "./api";
import { formatRestoreUntil, restorableUntil, useRestoreOwnClub } from "./ownArchive";
import { RevivalDialog } from "./RevivalDialog";

/**
 * Above every page of an archived club (08-frontend §9.2): since when, why, what that means, and how to revive it.
 * CM2-11 (#1393): owners, within 30 days, get "You can restore it until Tue 12 Jan." and Restore instead of revival.
 */
export function ArchivedBanner({ club }: { club: Club }) {
  const archivedAt = club.eras?.at(-1)?.endedAt;
  const reason = (club.archiveReason ?? club.reviewNote)?.trim().replace(/\.+$/, "");
  const { data: membership } = useMyMembership(club.id ?? "");
  const until = restorableUntil(club);
  return (
    <div role="status" className="flex gap-3 rounded-xl border bg-muted/50 p-4 text-sm">
      <ArchiveIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div className="space-y-1">
        <p className="font-medium">This club is archived{archivedAt && ` since ${formatDate(archivedAt)}`}</p>
        {reason && <p>{reason}.</p>}
        <p className="text-muted-foreground">Everything stays readable, but nothing new can be posted, and nobody can join.</p>
        {/* OA-2: within the 30 days owners restore it, and admins see until when; members, who get no date (restoreUntil
            is only for who may restore), are told the owners still can while restorable; revival comes after */}
        {until ? (membership?.owner ? <RestoreOwnClub club={club} until={until} /> : <p>Its owners can restore it until {formatRestoreUntil(until)}.</p>)
          : club.restorable ? <p>Its owners can still restore it.</p>
          : <RevivalDialog club={club} />}
      </div>
    </div>
  );
}

function RestoreOwnClub({ club, until }: { club: Club; until: string }) {
  const [open, setOpen] = useState(false);
  const name = club.name ?? "this club";
  const restore = useRestoreOwnClub({ id: club.id ?? "", name });
  const navigate = useNavigate();
  return (
    <>
      <p>You can restore it until {formatRestoreUntil(until)}.</p>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>Restore {name}…</Button>
      {/* CM2-7's Restore text; IL-3: the old invite links stay off, so the toast offers a new one */}
      <ConfirmDialog open={open} onClose={() => setOpen(false)} tone="default" title={`Restore ${name}?`}
                     description="It opens again as it was, with the same owners and the same era. Events cancelled by the archive stay cancelled."
                     confirmLabel="Restore club" busyLabel="Restoring…"
                     onConfirm={() => restore.mutateAsync().then(() => {
                       toast.success(`${name} is open again. Invite links made before the archive don't work any more.`, {
                         action: { label: "Make a new link", onClick: () => void navigate(`/c/${club.slug}/settings/invites`) },
                       });
                     })} />
    </>
  );
}
