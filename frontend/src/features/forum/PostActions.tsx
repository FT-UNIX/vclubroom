import { EllipsisIcon, PencilIcon, PinIcon, PinOffIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { Button } from "@/shared/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { type Post, useDeletePost, usePinPost } from "./api";
import { toastError } from "@/shared/ui/toastError";
import { toast } from "sonner";
import { isolate } from "@/shared/lib/bidi";
import { lazyDialog } from "@/shared/ui/lazyDialog";

// The size budget (E43-S15): the edit dialog (its fields and emoji autocomplete) loads when Edit is picked, not with
// every feed; one that doesn't load says so in a toast (lazyDialog, F1556-1)
const Edit = lazyDialog(() => import("./EditPostDialog").then((m) => m.EditPostDialog));
// #1556: deleting your own post (its confirm) and a moderator's Remove… (its reasons and note) load the same way
const Confirm = lazyDialog(() => import("@/shared/ui/ConfirmDialog").then((m) => m.ConfirmDialog));
const RemoveWithReason = lazyDialog(() => import("@/features/reports").then((m) => m.RemoveWithReasonDialog));

/**
 * What the viewer may do with a post (E09-S04): the server says which actions apply (canEdit, canPin, canDelete),
 * so the menu shows those only, and nothing at all when there are none.
 */
export function PostActions({ post, onDeleteOwn }: {
  post: Post;
  /** E57-S03 (DA-1): your own post without comments goes at once, with Undo; with comments, you're asked first. */
  onDeleteOwn: () => void;
}) {
  const channelId = post.channelId ?? "";
  const postId = post.id ?? "";
  const pin = usePinPost(channelId);
  const remove = useDeletePost(channelId);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  if (!post.canEdit && !post.canPin && !post.canDelete) return null;
  const mine = post.canEdit;
  const comments = post.commentCount ?? 0;

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label="Post actions"
                                             onPointerEnter={() => { if (post.canEdit) void Edit.preload().catch(() => undefined); }} />}>
          <EllipsisIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {post.canEdit && <DropdownMenuItem onClick={() => setEditing(true)}><PencilIcon /> Edit</DropdownMenuItem>}
          {post.canPin && (
            <DropdownMenuItem onClick={() => pin.mutate({ postId, pinned: !post.pinned }, { onError: (error) => toastError(error, "pin the post") })}>
              {post.pinned ? <><PinOffIcon /> Unpin</> : <><PinIcon /> Pin</>}
            </DropdownMenuItem>
          )}
          {post.canDelete && (
            <DropdownMenuItem variant="destructive" onClick={() => (mine && comments === 0 ? onDeleteOwn() : setDeleting(true))}>
              {/* "Delete" for your own, "Remove…" for someone else's, with a reason (#1185) */}
              <Trash2Icon /> {mine ? "Delete" : "Remove…"}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <Edit.Dialog post={post} open={editing} onClose={() => setEditing(false)} />
      {mine ? (
        <Confirm.Dialog action="delete the post" open={deleting} onClose={() => setDeleting(false)} confirmLabel="Delete post" busyLabel="Deleting…"
                       title="Delete your post?"
                       description={comments === 1 ? "Its comment stays." : `Its ${comments} comments stay.`}
                       onConfirm={() => remove.mutateAsync(postId)} />
      ) : (
        // OM-4, PT-20 (#1185): it disappears for members, no "removed by a moderator" line; the author is told why
        <RemoveWithReason.Dialog action="remove the post" open={deleting} onClose={() => setDeleting(false)} confirmLabel="Remove post"
                                title={`Remove ${isolate(post.author?.displayName ?? "this")}'s post?`}
                                description="It disappears for members. They're told the reason and your note, never who removed it."
                                onConfirm={(removal) => remove.mutateAsync({ postId, removal }).then(() => { toast.success("Post removed. The author is told."); })} />
      )}
    </>
  );
}
