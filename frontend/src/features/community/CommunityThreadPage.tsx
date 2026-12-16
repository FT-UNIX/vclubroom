import { ArrowLeftIcon } from "lucide-react";
import { useClearPushTag } from "@/shared/lib/useClearPushTag";
import { BackLink } from "@/shared/ui/BackLink";
import { Link, useParams } from "@/shared/navigation";
import { CustomEmojiProvider } from "@/features/emoji";
import { usePageTitle } from "@/shared/lib/usePageTitle";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Skeleton } from "@/shared/ui/skeleton";
import { useCommunityThread } from "./api";
import { CommunityComposer } from "./CommunityComposer";
import { CommunityPostCard } from "./CommunityPostCard";
import { failedLoad } from "@/shared/ui/failedLoad";
import { ApiError } from "@/shared/api/errors";
import { BlockedContent } from "@/features/profiles";

/** /community/posts/:postId (E32-S01): a post, its replies oldest first, and a reply box. */
export function CommunityThreadPage() {
  const { postId = "" } = useParams();
  useClearPushTag(postId ? `post:${postId}` : undefined);      // PE-3: the post's own page clears its pushes too
  const thread = useCommunityThread(postId);
  const { data, isPending, error } = thread;
  // R3A-1 (S-3, PT-20): missing, deleted or not mine to see all read "isn't available", never "not found" and never
  // the server's words; any other failure says it couldn't load, with Try again (IV2-6)
  const gone = !isPending && (isGone(error) || (!error && !data?.post));
  usePageTitle(gone ? "Post isn't available" : "Community post");
  return (
    <CustomEmojiProvider clubId={null} label="Community">
    <div className="max-w-2xl space-y-4">
      <BackLink to="/community" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline">
        <ArrowLeftIcon aria-hidden="true" className="size-4" /> Community
      </BackLink>
      {isPending ? <Skeleton className="h-40" /> : failedLoad(isGone(error) ? [] : thread, "this post") ?? (gone || !data?.post ? (
        <EmptyState title="This post isn't available." action={<Link to="/community" className="text-link text-sm underline underline-offset-4">Back to Community</Link>} />
      ) : (
        <>
          <ul aria-label="Post" className="rounded-xl border"><CommunityPostCard post={data.post} linkToThread={false} /></ul>
          {/* PT-20 (#1096): a deleted or removed first post keeps its thread and replies, but takes no new ones (the server
              refuses them, S09C-1) */}
          {/* 1096-1 (CO-3, failure-copy.md:181): in the reply box's place, the same words as COMMUNITY_THREAD_CLOSED */}
          {data.post.deleted || data.post.hidden
            ? <p className="text-sm text-muted-foreground">This post isn't available, so its thread takes no new replies.</p>
            : data.post.topic?.archived                               // #1096: an archived topic's threads take no replies
              ? <p className="text-sm text-muted-foreground">This topic is archived: you can read it, but not reply.</p>
              : <CommunityComposer replyTo={data.post.id} placeholder="Write a reply…" />}
          {!!data.replies?.length && (
            <ul aria-label="Replies" className="divide-y rounded-xl border">
              {/* CP-3 (#1096): a blocked person's reply is a line with Show, so the count matches what's there */}
              {data.replies.map((reply) => (
                <BlockedContent key={reply.id} authorId={reply.author?.id} kind="reply" listItem>
                  <CommunityPostCard post={reply} linkToThread={false} />
                </BlockedContent>
              ))}
            </ul>
          )}
        </>
      ))}
    </div>
    </CustomEmojiProvider>
  );
}

/** A 404 or 403: the post is gone or not for me, which reads the same (S-3). */
function isGone(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 404 || error.status === 403);
}
