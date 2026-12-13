import { EllipsisIcon, PencilIcon, PinIcon, PinOffIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/shared/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { Field, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { useEmojiAutocomplete } from "@/shared/ui/emojiAutocomplete";
import { Textarea } from "@/shared/ui/textarea";
import { preloadRemoveWithReasonDialog, RemoveWithReasonDialog } from "@/features/reports";
import { type Post, useDeletePost, useEditPost, usePinPost } from "./api";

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
      {/* F465-1: Remove… is one press away, so its dialog's code starts coming as the menu opens */}
      <DropdownMenu onOpenChange={(open) => { if (open && post.canDelete && !mine) preloadRemoveWithReasonDialog(); }}>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label="Post actions" />}>
          <EllipsisIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {post.canEdit && <DropdownMenuItem onClick={() => setEditing(true)}><PencilIcon /> Edit</DropdownMenuItem>}
          {post.canPin && (
            <DropdownMenuItem onClick={() => pin.mutate({ postId, pinned: !post.pinned }, { onError: (error) => toast.error(error.message) })}>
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
      {editing && <EditPostDialog post={post} onClose={() => setEditing(false)} />}
      {mine ? (
        <ConfirmDialog open={deleting} onClose={() => setDeleting(false)} confirmLabel="Delete post" busyLabel="Deleting…"
                       title="Delete your post?"
                       description={comments === 1 ? "Its comment stays." : `Its ${comments} comments stay.`}
                       onConfirm={() => remove.mutateAsync(postId)} />
      ) : (
        // OM-4, PT-20 (#1185): it disappears for members, no "removed by a moderator" line; the author is told why
        <RemoveWithReasonDialog open={deleting} onClose={() => setDeleting(false)} confirmLabel="Remove post"
                                title={`Remove ${post.author?.displayName ?? "this"}'s post?`}
                                description="It disappears for members. They're told the reason and your note, never who removed it."
                                onConfirm={(removal) => remove.mutateAsync({ postId, removal }).then(() => { toast.success("Post removed. The author is told."); })} />
      )}
    </>
  );
}

/** The title and text; attachments stay as they are. */
function EditPostDialog({ post, onClose }: { post: Post; onClose: () => void }) {
  const edit = useEditPost(post.channelId ?? "");
  const [title, setTitle] = useState(post.title ?? "");
  const [body, setBody] = useState(post.body ?? "");
  const empty = !body.trim() && !post.media?.length;
  const emoji = useEmojiAutocomplete<HTMLTextAreaElement>(body, setBody);     // #488: as in the composer

  function onSave() {
    edit.mutate({ postId: post.id ?? "", title: title.trim() || undefined, body: body.trim() }, {
      onSuccess: onClose,
      onError: (error) => toast.error(error.message),
    });
  }

  return (
    <Dialog open onOpenChange={(open, details) => {
      if (!open && !(details.reason === "escape-key" && emoji.list)) onClose();    // Esc closes the emoji list first
    }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit post</DialogTitle>
          <DialogDescription>Readers see that it was edited.</DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel htmlFor="post-title">Title (optional)</FieldLabel>
          <Input id="post-title" maxLength={140} value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="post-body">Text</FieldLabel>
          <Textarea {...emoji.fieldProps} onKeyDown={(event) => { emoji.onKeyDown(event); }}
                    id="post-body" rows={6} maxLength={20000} value={body} onChange={(e) => setBody(e.target.value)} />
          {emoji.list}
        </Field>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={empty || edit.isPending} onClick={onSave}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
