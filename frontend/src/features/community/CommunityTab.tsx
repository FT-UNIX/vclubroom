import { UsersRoundIcon } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Skeleton } from "@/shared/ui/skeleton";
import { useCommunityModeration, useCommunityPosts, useTopics } from "./api";
import { CommunityComposer } from "./CommunityComposer";
import { CommunityPostCard } from "./CommunityPostCard";
import { CommunityRoom } from "./CommunityRoom";
import { PeopleView } from "./PeopleView";
import { ErrorState } from "@/shared/ui/ErrorState";
import { FILL, useInChatLayout } from "@/shared/chat";

/**
 * The feed's Community tab (E32-S01): everyone's posts, newest first, filtered by topic, with a composer on top. With a
 * topic chosen, Chat opens its live room (E32-S02).
 */
export function CommunityTab() {
  const [section, setSection] = useState<"posts" | "people">("posts");
  const chat = useInChatLayout();                                 // E58-S01: a topic's room fills the height left
  return (
    <div className={cn("max-w-2xl space-y-4", chat && cn(FILL, "w-full"))}>
      <div role="group" aria-label="Community" className="inline-flex rounded-lg border p-0.5">
        {(["posts", "people"] as const).map((s) => (
          <button key={s} type="button" aria-pressed={section === s} onClick={() => setSection(s)}
                  className={cn("rounded-md px-3 py-1 text-sm", section === s ? "bg-muted font-medium" : "text-muted-foreground")}>
            {s === "posts" ? "Posts and chat" : "People"}
          </button>
        ))}
      </div>
      {section === "people" ? <PeopleView /> : <PostsAndChat />}
    </div>
  );
}

/** Topics, posts and each topic's live room (E32-S01, E32-S02). */
function PostsAndChat() {
  const { data: topics } = useTopics();
  const { data: moderation } = useCommunityModeration();
  const [topic, setTopic] = useState("");                         // a slug; "" for every topic
  const [view, setView] = useState<"posts" | "chat">("posts");
  const [following, setFollowing] = useState(false);              // E32-S07: only people I follow
  const current = topics?.find((t) => t.slug === topic);
  const { data, isPending, isError, refetch, isRefetching, fetchNextPage, hasNextPage, isFetchingNextPage } = useCommunityPosts(topic, following);
  const posts = data?.pages.flatMap((p) => p?.items ?? []) ?? [];
  const inRoom = !!current && view === "chat";
  return (
    <div className={cn("space-y-4", inRoom && FILL)}>
      {moderation?.moderator && (
        <p className="text-right text-sm"><Link to="/community/reports" className="underline">Community reports</Link></p>
      )}
      <div role="group" aria-label="Topics" className="flex flex-wrap gap-1.5">
        {[{ slug: "", name: "Everything" }, ...(topics ?? [])].map((t) => (
          <button key={t.slug} type="button" aria-pressed={topic === t.slug} onClick={() => setTopic(t.slug ?? "")}
                  className={cn("rounded-full border px-3 py-1 text-sm transition-colors hover:bg-muted",
                    topic === t.slug && "border-primary bg-primary text-primary-foreground hover:bg-primary/90")}>
            {t.name}
          </button>
        ))}
        <button type="button" aria-pressed={following} onClick={() => setFollowing((f) => !f)}
                className={cn("rounded-full border border-dashed px-3 py-1 text-sm transition-colors hover:bg-muted",
                  following && "border-solid border-primary bg-primary/10")}>
          Following
        </button>
      </div>
      {current && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground">{current.description}</p>
          <div role="group" aria-label="View" className="inline-flex rounded-lg border p-0.5">
            {(["posts", "chat"] as const).map((v) => (
              <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)}
                      className={cn("rounded-md px-3 py-1 text-sm", view === v ? "bg-muted font-medium" : "text-muted-foreground")}>
                {v === "posts" ? "Posts" : "Chat"}
              </button>
            ))}
          </div>
        </div>
      )}
      {inRoom ? <CommunityRoom topic={current} /> : (<>
      <CommunityComposer topics={topics} topicId={current?.id}
                         placeholder={current ? `Post in ${current.name}…` : "What's on your mind?"} />
      {isPending ? <Skeleton className="h-40" /> : isError && !data ? (
        <ErrorState what="the posts" onRetry={refetch} retrying={isRefetching} />
      ) : posts.length === 0 ? (
        <EmptyState icon={UsersRoundIcon} title="No posts yet"
                    description={following ? "Nobody you follow has posted here yet. Find people in the People view." : "Be the first: say hello to everyone."} />
      ) : (
        <>
          <ul aria-label="Community posts" className="divide-y rounded-xl border">
            {posts.map((post) => <CommunityPostCard key={post.id} post={post} showTopic={!topic} />)}
          </ul>
          {hasNextPage && (
            <Button variant="outline" onClick={() => fetchNextPage()} disabled={isFetchingNextPage}>
              {isFetchingNextPage ? "Loading…" : "Load more"}
            </Button>
          )}
        </>
      )}
      </>)}
    </div>
  );
}
