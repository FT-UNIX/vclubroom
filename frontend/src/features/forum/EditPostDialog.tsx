import { useState } from "react";
import { differs, useDiscardGuard } from "@/shared/ui/discardGuard";
import { Button } from "@/shared/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/shared/ui/dialog";
import { Field, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { useEmojiAutocomplete } from "@/shared/ui/emojiAutocomplete";
import { Textarea } from "@/shared/ui/textarea";
import { toastError } from "@/shared/ui/toastError";
import { type Post, useEditPost } from "./api";

/** The title and text; attachments stay as they are. */
export function EditPostDialog({ post, open, onClose }: { post: Post; open: boolean; onClose: () => void }) {
  const edit = useEditPost(post.channelId ?? "");
  const [title, setTitle] = useState(post.title ?? "");
  const [body, setBody] = useState(post.body ?? "");
  // IV17-2 (#1385, PT-33): an edit isn't dropped by Esc, Back or Cancel without asking
  const guard = useDiscardGuard({ changed: differs({ title, body }, { title: post.title ?? "", body: post.body ?? "" }),
    line: "Your changes to the post won't be saved.", close: onClose });
  const empty = !body.trim() && !post.media?.length;
  const emoji = useEmojiAutocomplete<HTMLTextAreaElement>(body, setBody);     // #488: as in the composer

  function onSave() {
    if (empty || edit.isPending) return;                    // #1385 (PT-30): pressable, says nothing new while it works
    edit.mutate({ postId: post.id ?? "", title: title.trim() || undefined, body: body.trim() }, {
      onSuccess: onClose,
      onError: (error) => toastError(error, "edit the post"),
    });
  }

  if (!open) return null;
  return (
    <Dialog open onOpenChange={(open, details) => {
      if (!open && !(details.reason === "escape-key" && emoji.list)) guard.onOpenChange(open, details);    // Esc closes the emoji list first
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
          <Button variant="ghost" onClick={guard.requestClose}>Cancel</Button>
          <Button busy={edit.isPending} aria-disabled={empty || undefined} onClick={onSave}>Save</Button>
        </DialogFooter>
      </DialogContent>
      {guard.confirm}
    </Dialog>
  );
}
