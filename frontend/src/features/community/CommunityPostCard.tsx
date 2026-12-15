import { MessageCircleIcon, PinIcon, QuoteIcon, Repeat2Icon, ShieldXIcon, Trash2Icon } from "lucide-react";
import { useRef, useState } from "react";
import { Link } from "@/shared/navigation";
import { toast } from "sonner";
import { MediaGallery } from "@/features/media";
import { RemoveWithReasonDialog, ReportButton } from "@/features/reports";
import { useMe } from "@/features/auth";
import { AUDIT_REASON, ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { UNDO_MS } from "@/shared/ui/useUndoable";
import { formatDateTime, formatRelative, formatTime } from "@/shared/lib/dates";
import { Button } from "@/shared/ui/button";
import { PersonLink } from "@/shared/ui/PersonLink";
import { ReactionBar } from "@/shared/ui/ReactionBar";
import { type CommunityPost, useCommunityModeration, useDeletePost, useMyPinnedPostId, useReactToPost, useRemovePost, useRestorePost, usePinToProfile, useRepost } from "./api";
import { CommunityComposer, communityDraft } from "./CommunityComposer";
import { useUndoable } from "@/shared/ui/useUndoable";
import { EmojiText } from "@/shared/ui/customEmoji";
import { toastError } from "@/shared/ui/toastError";
import { discardDraft } from "@/shared/chat/discardDraft";
import { isolate, personName } from "@/shared/lib/bidi";

/** The post a quote embeds (E32-S08): who and what, linking to it; removed ones say so. */
function QuotedPost({ post }: { post: CommunityPost }) {
  // #1482 (the design rule): removed or deleted, the server sends the quote without its text; it says so, never an
  // author with nothing under them
  if (post.deleted || post.body == null) return <p className="rounded-lg border px-3 py-2 text-sm text-muted-foreground italic">This post isn't available.</p>;
  return (
    <Link to={`/community/posts/${post.id}`} className="block rounded-lg border px-3 py-2 text-sm hover:bg-muted/50">
      <bdi className="font-medium">{personName(post.author)}</bdi>
      {post.author?.displayName && post.author.login && <span className="ml-1.5 text-muted-foreground">@{post.author.login}</span>}
      {post.body && <span className="mt-1 line-clamp-3 block break-words whitespace-pre-wrap"><EmojiText>{post.body}</EmojiText></span>}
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
  const quoteButton = useRef<HTMLButtonElement>(null);                // PT-6: Cancel gives focus back to Quote
  const remove = useDeletePost();
  const moderate = useRemovePost();
  const restore = useRestorePost();
  const react = useReactToPost();
  const { data: moderation } = useCommunityModeration();
  const [removing, setRemoving] = useState(false);                 // MO-14: why, before it goes
  const [restoring, setRestoring] = useState(false);
  const undo = useUndoable();                                   // E57-S03: your own post goes at once, with Undo
  if (undo.isHidden(post.id ?? "")) return null;
  if (post.deleted && !post.removal) {                          // MO-14: moderators still see a removed post, with why
    return <li className="p-4 text-sm text-muted-foreground italic">{post.hidden ? "Removed by a moderator." : "This was deleted."}</li>;
  }
  const name = post.author?.displayName ?? post.author?.login ?? "Someone";
  return (
    <li className="space-y-2 p-4">
      {repostedBy && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Repeat2Icon aria-hidden="true" className="size-3.5" />
          <PersonLink login={repostedBy.login} name={repostedBy.displayName ?? repostedBy.login} className="font-medium" /> reposted
        </p>
      )}
      <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
        <PersonLink login={post.author?.login} name={name} className="font-medium" />
        {post.author?.login && <span className="text-muted-foreground">@{post.author.login}</span>}
        <time suppressHydrationWarning dateTime={post.createdAt} title={post.createdAt ? formatDateTime(post.createdAt) : ""} className="text-xs text-muted-foreground">
          {post.createdAt ? formatRelative(post.createdAt) : ""}
        </time>
        {showTopic && post.topic && !post.rootId && (
          <span className="rounded-full bg-muted px-2 text-xs text-muted-foreground">{post.topic.name}</span>
        )}
      </div>
      {post.removal && (
        <RemovalBanner removal={post.removal} canRestore={!!me?.admin && !post.removal.purged} onRestore={() => setRestoring(true)} />
      )}
      {post.body && <p className="text-sm break-words whitespace-pre-wrap"><EmojiText>{post.body}</EmojiText></p>}
      {/* E62-S01: the gallery, each picture opening the viewer */}
      {!!post.media?.length && <MediaGallery media={post.media} />}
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
            <Button variant="ghost" size="sm" aria-pressed={!!post.repostedByMe} aria-disabled={repost.isPending || undefined}
                    aria-label={post.repostedByMe ? `Undo repost (${post.repostCount ?? 0})` : `Repost (${post.repostCount ?? 0})`}
                    onClick={() => { if (!repost.isPending) repost.mutate({ postId: post.id ?? "", repost: !post.repostedByMe }, { onError: (e) => toastError(e, post.repostedByMe ? "undo the repost" : "repost") }); }}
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
        {restoring && (
          <ConfirmDialog open={restoring} onClose={() => setRestoring(false)} action="restore the post" tone="default"
                         title="Restore this post?" description={`It shows in ${isolate(post.topic?.name ?? "Community")} again, and ${isolate(name.split(" ")[0])} is told.`}
                         confirmLabel="Restore post" busyLabel="Restoring…" reason={AUDIT_REASON}
                         onConfirm={(reason) => restore.mutateAsync({ postId: post.id ?? "", reason }).then(() => { toast.success("Post restored."); })} />
        )}
      </div>
      {quoting && (
        <CommunityComposer quoteOf={post.id} placeholder={`Add your thoughts on ${name}'s post…`} onDone={() => setQuoting(false)}
                           onCancel={(text) => discardDraft(communityDraft({ quoteOf: post.id }), text, "Quote discarded.",
                             { close: () => { setQuoting(false); quoteButton.current?.focus(); }, reopen: () => setQuoting(true) })} />
      )}
    </li>
  );
}

const removedDay = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Lisbon", weekday: "short", day: "numeric", month: "short" });

/**
 * MO-14 (#1080): what moderators and admins see on a removed post: who removed it and when, why, the note, and, past
 * the 90 days, that its text was erased. Admins can restore it (with a reason) until then.
 */
function RemovalBanner({ removal, canRestore, onRestore }: {
  removal: NonNullable<CommunityPost["removal"]>;
  canRestore: boolean;
  onRestore: () => void;
}) {
  const when = removal.removedAt ? `${removedDay.format(Date.parse(removal.removedAt)).replace(",", "")} at ${formatTime(removal.removedAt)}` : "";
  return (
    <div role="note" className="space-y-1 rounded-md border bg-muted px-3 py-2 text-sm text-muted-foreground">
      {/* the remover's account may be gone: then no name, never "Deleted account" as if someone */}
      <p>{removal.removedBy ? <>Removed by <bdi>{personName(removal.removedBy)}</bdi>{when && ` on ${when}`}.</> : `Removed${when && ` on ${when}`}.`}</p>
      {removal.reason && <p>Reason: <span dir="auto">{removal.reason}</span>.</p>}
      {removal.note && <p>Note: “<span dir="auto">{removal.note}</span>”</p>}
      {removal.purged && <p>Its text was erased after 90 days.</p>}
      {canRestore && <Button variant="outline" size="sm" onClick={onRestore}>Restore post…</Button>}
    </div>
  );
}
