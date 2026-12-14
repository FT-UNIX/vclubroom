import { MessageSquareIcon, PinIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { MediaGallery, usePostViewer } from "@/features/media";
import { BlockedContent } from "@/features/profiles";
import { ReportButton } from "@/features/reports";
import { formatDateTime, formatRelative } from "@/shared/lib/dates";
import { PersonLink } from "@/shared/ui/PersonLink";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardHeader } from "@/shared/ui/card";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { Markdown } from "@/shared/ui/Markdown";
import { useUndoable } from "@/shared/ui/useUndoable";
import { type Post, useDeletePost } from "./api";
import { Comments } from "./Comments";
import { PostActions } from "./PostActions";
import { Reactions } from "./Reactions";
import { personName } from "@/shared/lib/bidi";

/**
 * One post: author and time, optional title, Markdown body, players for its media, and its thread on demand.
 * context: where it was posted, for lists that mix channels (the club feed). The menu holds what the viewer may do.
 */
export function PostCard({ post, context }: { post: Post; context?: ReactNode }) {
  const author = personName(post.author);                       // PD-1
  const [showComments, setShowComments] = useState(false);       // closed by default: no request per post on a page
  const count = post.commentCount ?? 0;
  const remove = useDeletePost(post.channelId ?? "");
  const undo = useUndoable();                                   // E57-S03: your own post goes at once, with Undo
  const { viewer, onImage } = usePostViewer(post.media, post.body, !!post.deleted);   // E62-S01: one viewer per post
  if (undo.isHidden(post.id ?? "")) return null;
  return (
    <BlockedContent authorId={post.author?.id} kind="post">
    <Card>
      <CardHeader className="flex flex-row items-center gap-3">
        <ClubAvatar name={author} url={post.author?.avatarUrl} />
        <div className="min-w-0 text-sm">
          <p className="truncate font-medium"><PersonLink login={post.author?.login} name={author} /></p>
          {post.createdAt && (
            <time suppressHydrationWarning dateTime={post.createdAt} title={formatDateTime(post.createdAt)} className="text-muted-foreground">
              {formatRelative(post.createdAt)}{post.editedAt && " · edited"}
            </time>
          )}
          {context && <span className="text-muted-foreground"> · {context}</span>}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1">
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
            {post.body && <Markdown onImage={onImage}>{post.body}</Markdown>}
            {!!post.media?.length && <MediaGallery media={post.media} viewer={viewer} />}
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
        {showComments && <Comments post={post} />}
      </CardContent>
    </Card>
    </BlockedContent>
  );
}
