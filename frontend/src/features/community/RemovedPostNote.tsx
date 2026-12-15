import { useState } from "react";
import { toast } from "sonner";
import { formatTime } from "@/shared/lib/dates";
import { isolate, personName } from "@/shared/lib/bidi";
import { Button } from "@/shared/ui/button";
import { AUDIT_REASON, ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { type CommunityPost, useRestorePost } from "./api";

const removedDay = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Lisbon", weekday: "short", day: "numeric", month: "short" });

export type RemovedPostNoteProps = {
  removal: NonNullable<CommunityPost["removal"]>;
  canRestore: boolean;
  postId: string;
  topicName?: string;
  authorFirstName: string;
};

/**
 * MO-14 (#1080): what moderators and admins see on a removed post: who removed it and when, why, the note, and, past
 * the 90 days, that its text was erased. Admins can restore it (with a reason) until then.
 */
export function RemovedPostNote({ removal, canRestore, postId, topicName, authorFirstName }: RemovedPostNoteProps) {
  const restore = useRestorePost();
  const [restoring, setRestoring] = useState(false);
  const when = removal.removedAt ? `${removedDay.format(Date.parse(removal.removedAt)).replace(",", "")} at ${formatTime(removal.removedAt)}` : "";
  return (
    <div role="note" className="space-y-1 rounded-md border bg-muted px-3 py-2 text-sm text-muted-foreground">
      {/* the remover's account may be gone: then no name, never "Deleted account" as if someone */}
      <p>{removal.removedBy ? <>Removed by <bdi>{personName(removal.removedBy)}</bdi>{when && ` on ${when}`}.</> : `Removed${when && ` on ${when}`}.`}</p>
      {removal.reason && <p>Reason: <span dir="auto">{removal.reason}</span>.</p>}
      {removal.note && <p>Note: “<span dir="auto">{removal.note}</span>”</p>}
      {removal.purged && <p>Its text was erased after 90 days.</p>}
      {canRestore && <Button variant="outline" size="sm" onClick={() => setRestoring(true)}>Restore post…</Button>}
      {restoring && (
        <ConfirmDialog open={restoring} onClose={() => setRestoring(false)} action="restore the post" tone="default"
                       title="Restore this post?" description={`It shows in ${isolate(topicName ?? "Community")} again, and ${isolate(authorFirstName)} is told.`}
                       confirmLabel="Restore post" busyLabel="Restoring…" reason={AUDIT_REASON}
                       onConfirm={(reason) => restore.mutateAsync({ postId, reason }).then(() => { toast.success("Post restored."); })} />
      )}
    </div>
  );
}
