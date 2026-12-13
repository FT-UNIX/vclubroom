import { ArchiveIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import type { Club } from "./api";
import { formatRestoreUntil, ownArchiveLines, useArchiveOwnClub, useOwnArchivePreview } from "./ownArchive";

/**
 * CM2-11 (#1393, U-291 A): Settings › Ownership's last card. Any owner archives the club; Restore (in the archived
 * banner) undoes it within 30 days, so the toast has no Undo. Only for an active club (not while waiting for review).
 */
export function ArchiveOwnClub({ club }: { club: Club }) {
  const [open, setOpen] = useState(false);
  const name = club.name ?? "this club";
  const archive = useArchiveOwnClub({ id: club.id ?? "", name });
  const { data: preview } = useOwnArchivePreview(club.id ?? "", open);
  if (club.status !== "ACTIVE") return null;
  const lines = ownArchiveLines(preview);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Archive {name}</CardTitle>
        <CardDescription>
          Archiving closes {name}: members can still read everything, nobody can post or join, and upcoming events are cancelled. You can restore it within 30 days.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Button variant="outline" onClick={() => setOpen(true)}><ArchiveIcon /> Archive {name}…</Button>
      </CardContent>
      <ConfirmDialog open={open} onClose={() => setOpen(false)} tone="danger" title={`Archive ${name}?`}
                     description="Members can still read it, nobody can post or join, and its upcoming events are cancelled. You can restore it within 30 days."
                     reason={{ label: "Why? (optional; members see it)" }}
                     confirmLabel={`Archive ${name}`} busyLabel="Archiving…"
                     onConfirm={(reason) => archive.mutateAsync(reason).then((archived) => {
                       const until = archived?.restoreUntil;
                       toast.success(until ? `${name} is archived. You can restore it until ${formatRestoreUntil(until)}.` : `${name} is archived.`);
                     })}>
        {/* the live counts, once in; non-zero lines only */}
        {lines.length > 0 && (
          <ul className="space-y-1 text-sm text-muted-foreground" aria-label="What happens">
            {lines.map((line) => <li key={line}>{line}</li>)}
          </ul>
        )}
      </ConfirmDialog>
    </Card>
  );
}
