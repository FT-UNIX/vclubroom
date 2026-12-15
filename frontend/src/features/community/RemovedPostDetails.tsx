import { useState } from "react";
import { toast } from "sonner";
import { isolate } from "@/shared/lib/bidi";
import { Button } from "@/shared/ui/button";
import { AUDIT_REASON, ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { type CommunityPost, useRestorePost } from "./api";

export type RemovedPostNoteProps = {
  removal: NonNullable<CommunityPost["removal"]>;
  canRestore: boolean;
  postId: string;
  topicName?: string;
  authorFirstName: string;
};

/**
 * MO-14 (#1080), P620-1: the removed-post note's on-demand part, under its first line (RemovedPostNote): why, the
 * note, past the 90 days that its text was erased, and the admin's Restore (with a reason) until then.
 */
export function RemovedPostDetails({ removal, canRestore, postId, topicName, authorFirstName }: RemovedPostNoteProps) {
  const restore = useRestorePost();
  const [restoring, setRestoring] = useState(false);
  return (
    <>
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
    </>
  );
}
