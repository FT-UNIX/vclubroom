import { MessageCircleIcon, PencilIcon, PinIcon, QuoteIcon, Repeat2Icon, ShieldXIcon, Trash2Icon } from "lucide-react";
import { TeamPinLabel, TeamPinMenu } from "./TeamPin";
import { useRef, useState } from "react";
import { Link } from "@/shared/navigation";
import { toast } from "sonner";
import { LazyMediaGallery as MediaGallery } from "@/features/media";
import { RemoveWithReasonDialog, ReportButton } from "@/features/reports";
import { useMe } from "@/features/auth";
import { UNDO_MS } from "@/shared/ui/useUndoable";
import { Button } from "@/shared/ui/button";
import { PersonLink } from "@/shared/ui/PersonLink";
import { ReactionBar } from "@/shared/ui/ReactionBar";
import { type CommunityPost, MAX_LENGTH, useCommunityModeration, useDeletePost, useEditPost, useMyPinnedPostId, useReactToPost, useRemovePost, useRestorePost, usePinToProfile, useRepost } from "./api";
import { EditedMark } from "@/shared/chat";
import { Textarea } from "@/shared/ui/textarea";
import { CommunityComposer, communityDraft } from "./CommunityComposer";
import { RemovedPostNote } from "./RemovedPostNote";
import { useUndoable } from "@/shared/ui/useUndoable";
import { EmojiText } from "@/shared/ui/customEmoji";
import { toastError } from "@/shared/ui/toastError";
import { discardDraft } from "@/shared/chat/discardDraft";
import { isolate, personName } from "@/shared/lib/bidi";
import { RelativeTime } from "@/shared/ui/RelativeTime";

/** The post a quote embeds (E32-S08): who and what, linking to it; removed ones say so. */
function QuotedPost({ post }: { post: CommunityPost }) {
  // #1482 (the design rule): removed or deleted, the server sends the quote without its text; it says so, never an
  // author with nothing under them
  if (post.deleted || post.body == null) return <p className="rounded-lg border px-3 py-2 text-sm text-muted-foreground italic">This post isn't available.</p>;
  return (
    <Link to={`/community/posts/${post.id}`} className="block rounded-lg border px-3 py-2 text-sm hover:bg-muted/50">
      <bdi translate="no" className="font-medium">{personName(post.author)}</bdi>
      {post.author?.displayName && post.author.login && <span className="ml-1.5 text-muted-foreground">@{post.author.login}</span>}
      {post.body && <span dir="auto" className="mt-1 line-clamp-3 block break-words whitespace-pre-wrap"><EmojiText>{post.body}</EmojiText></span>}
    </Link>
  );
}

/**
 * One community post or reply: who, when, its topic, text, images, reactions, and its replies' count linking to the
 * thread. A repost shows the post it shares, under "… reposted"; a quote embeds the quoted post (E32-S08).
 */
export function CommunityPostCard({ post: item, linkToThread = true, showTopic = true }: {
  post: CommunityPost;
  linkToThread?: boolean;
  showTopic?: boolean;
}) {
  const repostedBy = item.repostOf && !item.deleted ? item.author : undefined;
  const post = item.repostOf && !item.deleted ? item.repostOf : item;
  const repost = useRepost();
  const pin = usePinToProfile();
  const { data: me } = useMe();
  const pinned = useMyPinnedPostId(post.mine ? me?.id : undefined) === post.id;
  const [quoting, setQuoting] = useState(false);
  // #1096: the author edits the words in place; Escape or Cancel keeps them as they were
  const [editing, setEditing] = useState<string | null>(null);
  const edit = useEditPost();
  // 1096-2: saved, focus goes to the post; Escape or Cancel, back to its pencil (each drawn again after the form goes)
  const card = useRef<HTMLLIElement>(null);
  const pencil = useRef<HTMLButtonElement>(null);
  const stopEditing = (to: "post" | "pencil") => {
    setEditing(null);
    requestAnimationFrame(() => {
      if (to === "pencil") { pencil.current?.focus(); return; }
      card.current?.setAttribute("tabindex", "-1");
      card.current?.focus();
    });
  };
  const quoteButton = useRef<HTMLButtonElement>(null);                // PT-6: Cancel gives focus back to Quote
  const remove = useDeletePost();
  const moderate = useRemovePost();
  const restore = useRestorePost();
  const react = useReactToPost();
  const { data: moderation } = useCommunityModeration();
  const [removing, setRemoving] = useState(false);                 // MO-14: why, before it goes
  const undo = useUndoable();                                   // E57-S03: your own post goes at once, with Undo
  if (undo.isHidden(post.id ?? "")) return null;
  if (post.deleted && !post.removal) {                          // MO-14: moderators still see a removed post, with why
    return <li className="p-4 text-sm text-muted-foreground italic">{post.hidden ? "Removed by a moderator." : "This was deleted."}</li>;
  }
  const name = personName(post.author);
  return (
    <li ref={card} className="space-y-2 p-4 outline-hidden">
      {repostedBy && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Repeat2Icon aria-hidden="true" className="size-3.5" />
          <PersonLink login={repostedBy.login} name={repostedBy.displayName ?? repostedBy.login} className="font-medium" /> reposted
        </p>
      )}
      <TeamPinLabel post={post} />{/* #1669 TP-1: shows once the feed says the post is pinned */}
      <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
        <PersonLink login={post.author?.login} name={name} className="font-medium" />
        {post.author?.login && <span className="text-muted-foreground">@{post.author.login}</span>}
        {post.createdAt && <RelativeTime standalone value={post.createdAt} className="text-xs text-muted-foreground" />}
        {showTopic && post.topic && !post.rootId && (
          <span className="rounded-full bg-muted px-2 text-xs text-muted-foreground">{post.topic.name}</span>
        )}
      </div>
      {post.removal && (
        <RemovedPostNote removal={post.removal} canRestore={!!me?.admin && !post.removal.purged} postId={post.id ?? ""}
                         topicName={post.topic?.name} authorFirstName={name.split(" ")[0]} />
      )}
      {editing !== null ? (
        <form className="space-y-2" onSubmit={(event) => {
          event.preventDefault();
          if (edit.isPending) return;
          edit.mutate({ postId: post.id ?? "", body: editing.trim() }, {
            onSuccess: () => stopEditing("post"),
            onError: (e) => toastError(e, "save your post", { known: {
              CANNOT_EDIT: "You can't edit this post any more.",
              COMMUNITY_NOT_YOURS: "You can only edit your own posts.",
            } }),
          });
        }}>
          <Textarea aria-label="Edit your post" value={editing} maxLength={MAX_LENGTH} autoFocus dir="auto"
                    onChange={(event) => setEditing(event.target.value)}
                    onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); stopEditing("pencil"); } }} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => stopEditing("pencil")}>Cancel</Button>
            <Button type="submit" size="sm" busy={edit.isPending} disabled={!editing.trim() && !post.media?.length}>Save</Button>
          </div>
        </form>
      ) : post.body && (
        <p dir="auto" className="text-sm break-words whitespace-pre-wrap">
          <EmojiText>{post.body}</EmojiText>{post.editedAt && <EditedMark at={post.editedAt} />}
        </p>
      )}
      {/* E62-S01: the gallery, each picture opening the viewer */}
      {!!post.media?.length && <MediaGallery media={post.media} from={personName(post.author)} />}
      {post.quoteOf && <QuotedPost post={post.quoteOf} />}
      <div className="flex flex-wrap items-center gap-1">
        <ReactionBar counts={post.reactionCounts} mine={post.myReactions}
                     onToggle={(emoji, add) => react.mutate({ postId: post.id ?? "", emoji, add }, { onError: (e) => toastError(e, add ? "add the reaction" : "remove the reaction") })} />
        {linkToThread && !post.rootId && (
          <Link to={`/community/posts/${post.id}`} aria-label={`Replies: ${post.replyCount ?? 0}`}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted">
            <MessageCircleIcon aria-hidden="true" className="size-3.5" /> {post.replyCount ?? 0}
          </Link>
        )}
        {!post.rootId && (
          <>
            <Button variant="ghost" size="sm" aria-pressed={!!post.repostedByMe} busy={repost.isPending}   /* CS-2 (#1702): focus stays */
                    aria-label={post.repostedByMe ? `Undo repost (${post.repostCount ?? 0})` : `Repost (${post.repostCount ?? 0})`}
                    onClick={() => !repost.isPending && repost.mutate({ postId: post.id ?? "", repost: !post.repostedByMe }, { onError: (e) => toastError(e, post.repostedByMe ? "undo the repost" : "repost") })}
                    className={post.repostedByMe ? "text-live-ink" : undefined}>   {/* IV19-3 */}
              <Repeat2Icon aria-hidden="true" className="size-3.5" /> {post.repostCount ? post.repostCount : ""}
            </Button>
            <Button ref={quoteButton} variant="ghost" size="sm" aria-label="Quote" onClick={() => setQuoting((q) => !q)}>
              <QuoteIcon aria-hidden="true" className="size-3.5" />
            </Button>
          </>
        )}
        {post.mine && !post.rootId && (
          // #1146 (R3B-18): a toggle that shows its state, so a pinned post can be unpinned here too
          <Button variant="ghost" size="sm" aria-label={pinned ? "Unpin" : "Pin"} aria-pressed={pinned} aria-disabled={pin.isPending || undefined}
                  title={pinned ? "Unpin from my profile" : "Pin to my profile"} className={pinned ? "text-primary" : undefined}
                  onClick={() => {
                    if (pin.isPending) return;
                    if (pinned) pin.mutate(null, { onSuccess: () => toast.success("Post unpinned."), onError: (e) => toastError(e, "unpin the post") });
                    else pin.mutate(post.id ?? "", { onSuccess: () => toast.success("Pinned to your profile."), onError: (e) => toastError(e, "pin the post") });
                  }}>
            <PinIcon aria-hidden="true" className="size-3.5" />
          </Button>
        )}
        {post.mine && editing === null && !post.topic?.archived && (
          <Button ref={pencil} variant="ghost" size="sm" aria-label="Edit" onClick={() => setEditing(post.body ?? "")}>
            <PencilIcon aria-hidden="true" className="size-3.5" />
          </Button>
        )}
        {post.mine ? (
          <Button variant="ghost" size="sm" aria-label="Delete"
                  onClick={() => undo.run(post.id ?? "", { action: "delete the post",
                    message: "Post deleted.", keepHidden: true, commit: () => remove.mutateAsync(post.id ?? ""),
                  })}>
            <Trash2Icon aria-hidden="true" className="size-3.5" />
          </Button>
        ) : (
          <ReportButton targetType="COMMUNITY_POST" targetId={post.id ?? ""} variant="icon" />
        )}
        <TeamPinMenu post={post} isPost={!item.repostOf && !post.rootId} />{/* #1669: admins only */}
        {moderation?.moderator && !post.mine && !post.removal && (
          <Button variant="ghost" size="sm" aria-label="Remove as moderator…" aria-disabled={moderate.isPending || undefined}
                  onClick={() => { if (!moderate.isPending) setRemoving(true); }}>
            <ShieldXIcon aria-hidden="true" className="size-3.5" />
          </Button>
        )}
        {removing && (
          <RemoveWithReasonDialog action="remove the post" open={removing} onClose={() => setRemoving(false)} confirmLabel="Remove post"
                                  title={`Remove ${isolate(name)}'s post?`}
                                  description="It disappears from Community. They're told the reason and your note, never who removed it."
                                  onConfirm={(removal) => moderate.mutateAsync({ postId: post.id ?? "", removal }).then(() => {
                                    // MO-14: the remover's Undo, for 10 s, puts it back without a reason
                                    toast.success("Post removed. The author is told.", {
                                      duration: UNDO_MS,
                                      action: { label: "Undo", onClick: () => restore.mutate({ postId: post.id ?? "" }, {
                                        onSuccess: () => toast.success("Post restored."), onError: (e) => toastError(e, "restore the post"),
                                      }) },
                                    });
                                  })} />
        )}
      </div>
      {quoting && (
        <CommunityComposer quoteOf={post.id} placeholder={`Add your thoughts on ${isolate(name)}'s post…`} onDone={() => setQuoting(false)}
                           onCancel={(text) => discardDraft(communityDraft({ quoteOf: post.id }), text, "Quote discarded.",
                             { close: () => { setQuoting(false); quoteButton.current?.focus(); }, reopen: () => setQuoting(true) })} />
      )}
    </li>
  );
}

