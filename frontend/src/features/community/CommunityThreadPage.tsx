import { ArrowLeftIcon } from "lucide-react";
import { BackLink } from "@/shared/ui/BackLink";
import { useParams } from "@/shared/navigation";
import { CustomEmojiProvider } from "@/features/emoji";
import { usePageTitle } from "@/shared/lib/usePageTitle";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Skeleton } from "@/shared/ui/skeleton";
import { useCommunityThread } from "./api";
import { CommunityComposer } from "./CommunityComposer";
import { CommunityPostCard } from "./CommunityPostCard";
import { useClearPushTag } from "@/shared/lib/useClearPushTag";

/** /community/posts/:postId (E32-S01): a post, its replies oldest first, and a reply box. */
export function CommunityThreadPage() {
  const { postId = "" } = useParams();
  useClearPushTag(postId ? `post:${postId}` : undefined);      // PE-3: the post's own page clears its pushes too
  const { data, isPending, isError, error } = useCommunityThread(postId);
  usePageTitle(!isPending && (isError || !data?.post) ? "Post not found" : "Community post");
  return (
    <CustomEmojiProvider clubId={null} label="Community">
    <div className="max-w-2xl space-y-4">
      <BackLink to="/community" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline">
        <ArrowLeftIcon aria-hidden="true" className="size-4" /> Community
      </BackLink>
      {isPending ? <Skeleton className="h-40" /> : isError || !data?.post ? (
        <EmptyState title="Post not found" description={error?.message ?? "This post doesn't exist any more."} />
      ) : (
        <>
          <ul aria-label="Post" className="rounded-xl border"><CommunityPostCard post={data.post} linkToThread={false} /></ul>
          <CommunityComposer replyTo={data.post.id} placeholder="Write a reply…" />
          {!!data.replies?.length && (
            <ul aria-label="Replies" className="divide-y rounded-xl border">
              {data.replies.map((reply) => <CommunityPostCard key={reply.id} post={reply} linkToThread={false} />)}
            </ul>
          )}
        </>
      )}
    </div>
    </CustomEmojiProvider>
  );
}
