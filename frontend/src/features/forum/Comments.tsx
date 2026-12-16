import { useEffect, useId, useRef, useState } from "react";
import { fieldFailures } from "@/shared/ui/fieldFailures";
import { useClearPushTag } from "@/shared/lib/useClearPushTag";
import { toast } from "sonner";
import { BlockedContent } from "@/features/profiles";
import { RemoveWithReasonDialog, ReportButton } from "@/features/reports";
import { formatDateTime, formatRelative } from "@/shared/lib/dates";
import { jumpTo } from "@/shared/lib/jumpTo";
import { PersonLink } from "@/shared/ui/PersonLink";
import { Button } from "@/shared/ui/button";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { useUndoable } from "@/shared/ui/useUndoable";
import { Skeleton } from "@/shared/ui/skeleton";
import { Textarea } from "@/shared/ui/textarea";
import { type Comment, type Post, useAddComment, useComments, useDeleteComment, useEditComment, usePostLive } from "./api";
import { SystemRow } from "@/shared/ui/SystemRow";
import { Reactions } from "./Reactions";
import { EmojiText } from "@/shared/ui/customEmoji";
import { useEmojiAutocomplete } from "@/shared/ui/emojiAutocomplete";
import { cn } from "@/shared/lib/utils";
import { HIT_AREA_44 } from "@/shared/ui/hitArea";
import { toastError } from "@/shared/ui/toastError";
import { failedLoad } from "@/shared/ui/failedLoad";
import { draftBoxProps, useDraftText } from "@/shared/chat/placeDrafts";
import { discardDraft } from "@/shared/chat/discardDraft";
import { isolate, personName } from "@/shared/lib/bidi";

/** FUB-1: where a post's new comment, or a reply to one of its comments, is kept as a draft. */
const commentDraft = (postId: string, parentId?: string) => (parentId ? `comment.${postId}.reply.${parentId}` : `comment.${postId}`);

/**
 * The thread under a post (08-frontend §9.3): comments oldest first, each with its replies below it, one level
 * deep (BR-17). Writers get a comment box and a Reply button; readers and earlier eras only read. Authors edit and
 * delete their comments, moderators delete anyone's (canEdit, canDelete); a deleted one keeps its replies.
 * target: a comment or reply to open at (#981): pages load until it's there, then it comes into view, highlighted
 * (PT-14). One that isn't there any more says so, and onTargetGone shows the post instead.
 */
export function Comments({ post, target, onTargetGone }: { post: Post; target?: string; onTargetGone?: () => void }) {
  const postId = post.id ?? "";
  useClearPushTag(postId ? `post:${postId}` : undefined);    // PE-3b: where a forum post is read, its pushes go
  const commentsQuery = useComments(postId);
  const { data, isPending, hasNextPage, fetchNextPage, isFetchingNextPage } = commentsQuery;
  const reached = useRef(false);
  useEffect(() => {
    if (!target || reached.current || isPending || isFetchingNextPage) return;
    const element = document.getElementById(`comment-${target}`);
    if (element) {
      reached.current = true;
      jumpTo(element);
    } else if (hasNextPage) {
      void fetchNextPage();                                 // further down the thread
    } else {
      reached.current = true;
      toast("This comment isn't available.");              // NM-1 (#981): deleted, removed or never there
      onTargetGone?.();
    }
  }, [target, data, isPending, hasNextPage, isFetchingNextPage, fetchNextPage, onTargetGone]);
  usePostLive(postId);                                      // other people's comments and reactions, live
  // One mutation for the thread: it stays mounted when the reply box closes, so the error toast still runs.
  const add = useAddComment(postId, post.channelId ?? "");
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const refocus = useRef<string | null>(null);
  const remove = useDeleteComment(postId);
  const undo = useUndoable();              // E57-S03: your own comment without replies goes at once, with Undo
  const comments = (data?.pages.flatMap((page) => page.items ?? []) ?? []).filter((c) => !undo.isHidden(c.id ?? ""));
  const deleteOwn = (comment: Comment) => () => undo.run(comment.id ?? "", { action: "delete the comment",
    message: "Comment deleted.", keepHidden: true, commit: () => remove.mutateAsync(comment.id ?? ""),
  });
  const topLevel = comments.filter((comment) => !comment.parentId);
  const canWrite = !post.readOnly && !post.deleted;

  // #1704: a comment the server refuses (empty, too long) is said under its own box, keeping the text
  const [boxError, setBoxError] = useState<{ box: string; text: string } | null>(null);
  const errorFor = (box: string) => (boxError?.box === box ? boxError.text : undefined);

  function send(body: string, parentId: string | undefined, clear: () => void) {
    add.mutate({ body, parentId, draft: commentDraft(postId, parentId) }, {   // the hook clears the draft (#1359 review)
      onSuccess: () => {
        clear();
        setReplyTo(null);
      },
      onError: (error) => {
        const line = commentLine(error);
        if (line) setBoxError({ box: parentId ?? "", text: line });
        else toastError(error, "post the comment");                        // e.g. HISTORY_READ_ONLY
      },
    });
  }

  return (
    <div className="space-y-3 border-t pt-3">
      {isPending ? (
        <Skeleton className="h-12" aria-hidden="true" />
      ) : failedLoad(commentsQuery, "the comments", { compact: true }) ?? (topLevel.length === 0 ? (
        <p className="text-sm text-muted-foreground">No comments yet.</p>
      ) : (
        <ul aria-label="Comments" className="space-y-3">
          {topLevel.map((comment) => {
            const replies = comments.filter((reply) => reply.parentId === comment.id);
            return (
              <li key={comment.id} className="space-y-2">
                <CommentItem id={`comment-${comment.id}`} comment={comment} readOnly={!canWrite} onDeleteOwn={replies.length === 0 ? deleteOwn(comment) : undefined} />
                {replies.length > 0 && (
                  <ul aria-label={`Replies to ${isolate(comment.author?.displayName ?? "this comment")}`} className="ml-4 space-y-2 border-l pl-3">
                    {replies.map((reply) => <li key={reply.id}><CommentItem id={`comment-${reply.id}`} comment={reply} readOnly={!canWrite} onDeleteOwn={deleteOwn(reply)} /></li>)}
                  </ul>
                )}
                {canWrite && !comment.deleted && (replyTo === comment.id ? (
                  <div className="ml-4 pl-3">
                    <CommentBox label="Write a reply" draft={commentDraft(postId, comment.id)} busy={add.isPending} autoFocus
                                onCancel={(text) => discardDraft(commentDraft(postId, comment.id), text, "Reply discarded.",
                                  { close: () => { refocus.current = comment.id ?? null; setReplyTo(null); }, reopen: () => setReplyTo(comment.id ?? null) })}
                                error={errorFor(comment.id ?? "")} onEdited={() => setBoxError(null)}
                                onSend={(body, clear) => send(body, comment.id, clear)} />
                  </div>
                ) : (
                  <Button variant="link" size="sm" className={cn(HIT_AREA_44, "h-auto px-0 pointer-coarse:px-0")} onClick={() => setReplyTo(comment.id ?? null)}
                          // PT-6: after Cancel, focus goes back to the Reply that opened the box
                          ref={(button) => { if (button && refocus.current === comment.id) { refocus.current = null; button.focus(); } }}>Reply</Button>
                ))}
              </li>
            );
          })}
        </ul>
      ))}
      {hasNextPage && (
        <Button variant="ghost" size="sm" aria-disabled={isFetchingNextPage || undefined} onClick={() => { if (!isFetchingNextPage) void fetchNextPage(); }}>
          {isFetchingNextPage ? "Loading…" : "Load more comments"}
        </Button>
      )}
      {canWrite && <CommentBox label="Write a comment" draft={commentDraft(postId)} busy={add.isPending} error={errorFor("")} onEdited={() => setBoxError(null)}
                              onSend={(body, clear) => send(body, undefined, clear)} />}
    </div>
  );
}

/**
 * id: where a link can jump to (#981), on the comment itself, not its replies. KB-1: it's an article named by its author
 * and time, so the focus a jump gives it reads as that comment, not a bare group.
 */
function CommentItem({ id, comment, readOnly, onDeleteOwn }: { id: string; comment: Comment; readOnly: boolean; onDeleteOwn?: () => void }) {
  const head = `${id}-head`;
  if (comment.systemKind && !comment.deleted) {                                     // E36-S03: a goal's milestone marker
    return <div id={id} role="article" aria-labelledby={head}><div id={head}><SystemRow kind={comment.systemKind} person={comment.author} body={comment.body} at={comment.createdAt} /></div></div>;
  }
  return <div id={id} role="article" aria-labelledby={head} className="rounded-md"><UserComment headId={head} comment={comment} readOnly={readOnly} onDeleteOwn={onDeleteOwn} /></div>;
}

/** onDeleteOwn: set for your own comment without replies, which goes with Undo. Otherwise Delete asks first. */
function UserComment({ headId, comment, readOnly, onDeleteOwn }: { headId?: string; comment: Comment; readOnly: boolean; onDeleteOwn?: () => void }) {
  const author = personName(comment.author);                    // PD-1
  const postId = comment.postId ?? "";
  const edit = useEditComment(postId);
  const remove = useDeleteComment(postId);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [editError, setEditError] = useState<string | undefined>();          // #1704
  return (
    <BlockedContent authorId={comment.author?.id} kind="comment">
    <div className="flex gap-2 text-sm">
      <ClubAvatar name={author} url={comment.author?.avatarUrl} size="sm" />
      <div className="min-w-0 flex-1">
        <p id={headId}>
          <PersonLink login={comment.author?.login} name={author} className="font-medium" />{" "}
          {comment.createdAt && (
            <time suppressHydrationWarning dateTime={comment.createdAt} title={formatDateTime(comment.createdAt)} className="text-xs text-muted-foreground">
              {formatRelative(comment.createdAt)}{comment.editedAt && " · edited"}
            </time>
          )}
        </p>
        {comment.deleted ? (
          // PT-20 (#1185): the same neutral line whoever took it down
          <p className="text-muted-foreground italic">This comment isn't available.</p>
        ) : editing ? (
          <CommentBox label="Edit your comment" initial={comment.body ?? ""} submitLabel="Save" busy={edit.isPending} autoFocus
                      onCancel={() => { setEditing(false); setEditError(undefined); }} error={editError} onEdited={() => setEditError(undefined)}
                      onSend={(body) => edit.mutate({ commentId: comment.id ?? "", body }, {
                        onSuccess: () => setEditing(false),
                        onError: (error) => { const line = commentLine(error); if (line) setEditError(line); else toastError(error, "save the comment"); },
                      })} />
        ) : (
          <>
            <p dir="auto" className="break-words whitespace-pre-wrap"><EmojiText>{comment.body ?? ""}</EmojiText></p>
            <div className="flex flex-wrap items-center gap-2">
              <Reactions target={{ kind: "comment", id: comment.id ?? "", postId }}
                         counts={comment.reactionCounts} mine={comment.myReactions} readOnly={readOnly} />
              {comment.canEdit && <Button variant="link" size="sm" className="h-auto px-0 pointer-coarse:px-0 text-muted-foreground" onClick={() => setEditing(true)}>Edit</Button>}
              {comment.canDelete && <Button variant="link" size="sm" className="h-auto px-0 pointer-coarse:px-0 text-muted-foreground" onClick={() => (comment.canEdit && onDeleteOwn ? onDeleteOwn() : setDeleting(true))}>{comment.canEdit ? "Delete" : "Remove…"}</Button>}
              {!comment.canEdit && comment.id && <ReportButton targetType="COMMENT" targetId={comment.id} />}
            </div>
          </>
        )}
      </div>
      {comment.canEdit ? (
        <ConfirmDialog action="delete the comment" open={deleting} onClose={() => setDeleting(false)} title="Delete your comment?" confirmLabel="Delete comment"
                       busyLabel="Deleting…" description="Its replies stay." onConfirm={() => remove.mutateAsync(comment.id ?? "")} />
      ) : (
        // #1185: someone else's, by a moderator: a reason, and the author is told
        <RemoveWithReasonDialog action="remove the comment" open={deleting} onClose={() => setDeleting(false)} title={`Remove ${isolate(author)}'s comment?`} confirmLabel="Remove comment"
                                description="It disappears for members. They're told the reason and your note, never who removed it."
                                onConfirm={(removal) => remove.mutateAsync({ commentId: comment.id ?? "", removal }).then(() => { toast.success("Comment removed. The author is told."); })} />
      )}
    </div>
    </BlockedContent>
  );
}

/** #1704: a comment the server refused, in the box's words; undefined when it's not about the text. */
function commentLine(error: unknown): string | undefined {
  return fieldFailures(error, { body: { required: "Write a comment first.", tooLong: "Use 5,000 characters or fewer." } }).body;
}

function CommentBox({ label, busy, autoFocus, initial = "", draft, submitLabel, onSend, onCancel, error, onEdited }: {
  label: string;
  /** #1704: what the server refused about the text, said under it (the text stays) */
  error?: string;
  onEdited?: () => void;
  /** FUB-1: where the text is kept as a draft across a reload (not for an edit, which starts from the comment) */
  draft?: string;
  busy: boolean;
  autoFocus?: boolean;
  initial?: string;
  submitLabel?: string;
  onSend: (body: string, clear: () => void) => void;
  /** With the text in the box, for a draft to be discarded (or not) */
  onCancel?: (text: string) => void;
}) {
  const [drafted, setDrafted, read] = useDraftText(draft);
  const [edited, setEdited] = useState(initial);
  const [body, setBody] = draft ? [drafted, setDrafted] : [edited, setEdited];
  const emoji = useEmojiAutocomplete<HTMLTextAreaElement>(body, setBody);     // E39-S03
  const errorId = useId();
  // IV6-1 (#1384): Comment stays pressable; sent empty, it says so under the box
  const [emptyTried, setEmptyTried] = useState(false);
  const shown = emptyTried && !body.trim() ? "Write a comment first." : error;
  useEffect(() => {                                                // the box with the problem gets focus (PT-30)
    if (shown) document.querySelector<HTMLElement>(`[aria-describedby~="${CSS.escape(errorId)}"]`)?.focus();
  }, [shown, errorId]);
  return (
    <form
      className="flex flex-col gap-2 sm:flex-row sm:items-end"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        if (!body.trim()) { setEmptyTried(true); return; }
        onSend(body.trim(), () => setBody(""));
      }}
    >
      <div className="min-w-0 flex-1 space-y-1">
        <Textarea {...emoji.fieldProps} onKeyDown={(event) => { emoji.onKeyDown(event); }}
                  {...draftBoxProps(!draft || read)} aria-label={label} placeholder={`${label}…`} rows={1} className="min-h-9" autoFocus={autoFocus}
                  value={body} onChange={(event) => { setBody(event.target.value); setEmptyTried(false); onEdited?.(); }}
                  aria-invalid={!!shown || undefined} aria-describedby={shown ? errorId : undefined} />
        {emoji.list}
        {shown && <p id={errorId} className="text-xs font-medium text-destructive-ink">{shown}</p>}
      </div>
      <div className="flex gap-2">
        {onCancel && <Button type="button" variant="ghost" size="sm" onClick={() => onCancel(body)}>Cancel</Button>}
        <Button type="submit" size="sm" busy={busy}>{submitLabel ?? (onCancel ? "Send reply" : "Comment")}</Button>
      </div>
    </form>
  );
}
