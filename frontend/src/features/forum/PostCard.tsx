import { MessageSquareIcon, PinIcon } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { MediaGallery, usePostViewer } from "@/features/media";
import { BlockedContent } from "@/features/profiles";
import { ReportButton } from "@/features/reports";
import { formatDateTime, formatRelative } from "@/shared/lib/dates";
import { jumpTo } from "@/shared/lib/jumpTo";
import { PersonLink } from "@/shared/ui/PersonLink";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardHeader } from "@/shared/ui/card";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { Markdown } from "@/shared/ui/Markdown";
import { useUndoable } from "@/shared/ui/useUndoable";
import { type Post, useDeletePost } from "./api";
import { PostActions } from "./PostActions";
import { Reactions } from "./Reactions";
import { personName } from "@/shared/lib/bidi";
import { Comments } from "./LazyComments";

/**
 * One post: author and time, optional title, Markdown body, players for its media, and its thread on demand.
 * context: where it was posted, for lists that mix channels (the club feed). The menu holds what the viewer may do.
 * target: a link or a notification opened the channel at this post (#981): it comes into view, highlighted (PT-14),
 * or, given a comment, its thread opens and that comment does.
 */
export function PostCard({ post, context, target }: { post: Post; context?: ReactNode; target?: { comment?: string } }) {
  const author = personName(post.author);                       // PD-1
  // Closed by default: no request per post on a page. Open when a comment of it is the target.
  const [showComments, setShowComments] = useState(!!target?.comment);
  const cardId = `post-${post.id}`;
  const jumpHere = !!target && !target.comment;
  useEffect(() => {
    const card = jumpHere ? document.getElementById(cardId) : null;
    if (card) jumpTo(card);
  }, [jumpHere, cardId]);
  const count = post.commentCount ?? 0;
  const remove = useDeletePost(post.channelId ?? "");
  const undo = useUndoable();                                   // E57-S03: your own post goes at once, with Undo
  const { viewer, onImage } = usePostViewer(post.media, post.body, !!post.deleted, author);   // MD-1: "Picture from …"   // E62-S01: one viewer per post
  if (undo.isHidden(post.id ?? "")) return null;
  return (
    <BlockedContent authorId={post.author?.id} kind="post">
    <Card id={cardId}>
      {/* VS-3 (#1758, PT-8b): at large text below lg the post's actions go under the name, which keeps the row */}
      <CardHeader className="flex flex-row items-center gap-3 max-lg:large-text:flex-wrap">
        <ClubAvatar name={author} url={post.author?.avatarUrl} />
        <div className="min-w-0 text-sm max-lg:large-text:flex-1">
          <p className="line-clamp-2 break-words font-medium"><PersonLink login={post.author?.login} name={author} /></p>
          {post.createdAt && (
            <time suppressHydrationWarning dateTime={post.createdAt} title={formatDateTime(post.createdAt)} className="text-muted-foreground">
              {formatRelative(post.createdAt)}{post.editedAt && " · edited"}
            </time>
          )}
          {context && <span className="text-muted-foreground"> · {context}</span>}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1 max-lg:large-text:ml-0 max-lg:large-text:basis-full">
          {post.pinned && <Badge variant="secondary"><PinIcon aria-hidden="true" /> Pinned</Badge>}
          <PostActions post={post} onDeleteOwn={() => undo.run(post.id ?? "", { action: "delete the post",
            message: "Post deleted.", keepHidden: true, commit: () => remove.mutateAsync(post.id ?? ""),
          })} />
          {!post.canEdit && !post.deleted && post.id && <ReportButton targetType="POST" targetId={post.id} variant="icon" />}
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {post.deleted ? (
          <p className="text-sm text-muted-foreground italic">
            {/* PT-20 (#1185): the one neutral line, whoever took it down */}
            This post isn't available.
          </p>
        ) : (
          <>
            {post.title && <h3 dir="auto" className="text-lg font-semibold">{post.title}</h3>}
            {post.body && <Markdown onImage={onImage} pictureAlt={`Picture from ${personName(post.author)}`}>{post.body}</Markdown>}
            {!!post.media?.length && <MediaGallery media={post.media} viewer={viewer} from={author} />}
            {viewer.element}
          </>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {!post.deleted && (
            <Reactions target={{ kind: "post", id: post.id ?? "", channelId: post.channelId ?? "" }}
                       counts={post.reactionCounts} mine={post.myReactions} readOnly={post.readOnly} />
          )}
          <Button variant="ghost" size="sm" className="text-muted-foreground" aria-expanded={showComments}
                  onClick={() => setShowComments((open) => !open)}>
            <MessageSquareIcon aria-hidden="true" />
            {count} {count === 1 ? "comment" : "comments"}
          </Button>
        </div>
        {showComments && <Comments post={post} target={target?.comment}
                                   onTargetGone={() => { const card = document.getElementById(cardId); if (card) jumpTo(card); }} />}
      </CardContent>
    </Card>
    </BlockedContent>
  );
}
