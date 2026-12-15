import { ArchiveIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import type { Club } from "./api";
import { archiveRefusals, formatRestoreUntil, ownArchiveLines, restorableUntil, useArchiveOwnClub, useOwnArchivePreview } from "./ownArchive";
import { OwnerArchiveState } from "./ArchivedBanner";
import { isolate } from "@/shared/lib/bidi";

/**
 * CM2-11 (#1393, U-291 A): Settings › Ownership's last card. Any owner archives the club; Restore (in the archived
 * banner) undoes it within 30 days, so the toast has no Undo. Only for an active club (not while waiting for review).
 */
export function ArchiveOwnClub({ club }: { club: Club }) {
  const [open, setOpen] = useState(false);
  const name = club.name ?? "this club";
  const archive = useArchiveOwnClub({ id: club.id ?? "", name });
  const { data: preview, isPending: counting, isError } = useOwnArchivePreview(club.id ?? "", open);
  // CM2-11: once archived, the card says what the banner says to owners (Restore, admins only, or past 30 days)
  if (club.status === "ARCHIVED") {
    return (
      <Card>
        <CardHeader><CardTitle>{isolate(name)} is archived</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm"><OwnerArchiveState club={club} owner until={restorableUntil(club)} /></CardContent>
      </Card>
    );
  }
  if (club.status !== "ACTIVE") return null;
  const lines = ownArchiveLines(preview);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Archive {isolate(name)}</CardTitle>
        <CardDescription>
          Archiving closes {isolate(name)}: members can still read everything, nobody can post or join, and upcoming events are cancelled. You can restore it within 30 days.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Button variant="outline" onClick={() => setOpen(true)}><ArchiveIcon /> Archive {isolate(name)}…</Button>
      </CardContent>
      <ConfirmDialog action={`archive ${isolate(name)}`} known={archiveRefusals(name)} open={open} onClose={() => setOpen(false)} tone="danger" title={`Archive ${isolate(name)}?`}
                     description="Members can still read it, nobody can post or join, and its upcoming events are cancelled. You can restore it within 30 days."
                     reason={{ label: "Why? (optional; members see it)" }}
                     confirmLabel={`Archive ${isolate(name)}`} busyLabel="Archiving…"
                     onConfirm={(reason) => archive.mutateAsync(reason).then((archived) => {
                       const until = archived?.restoreUntil;
                       toast.success(until ? `${isolate(name)} is archived. You can restore it until ${formatRestoreUntil(until)}.` : `${isolate(name)} is archived.`);
                     })}>
        {/* OA-1: the live counts in a polite region (non-zero lines only); the button works meanwhile, or without them */}
        <div aria-live="polite" className="text-sm text-muted-foreground">
          {isError ? <p>Couldn't count what this affects. Members are still told.</p>
            : counting ? <p>Counting what this affects…</p>
            : lines.length > 0 && <ul className="space-y-1" aria-label="What happens">{lines.map((line) => <li key={line}>{line}</li>)}</ul>}
        </div>
      </ConfirmDialog>
    </Card>
  );
}
