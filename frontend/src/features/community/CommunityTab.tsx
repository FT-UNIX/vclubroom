import { CheckIcon, ChevronDownIcon, UsersRoundIcon } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { cn } from "@/shared/lib/utils";
import { BottomSheet } from "@/shared/ui/BottomSheet";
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
    <div className={cn("max-w-2xl", chat ? cn(FILL, "w-full max-sm:space-y-0 sm:space-y-4") : "space-y-4")}>
      <div role="group" aria-label="Community" className={cn("inline-flex rounded-lg border p-0.5", chat && "max-sm:hidden")}>
        {(["posts", "people"] as const).map((s) => (
          <button key={s} type="button" aria-pressed={section === s} onClick={() => setSection(s)}
                  className={cn("rounded-md px-3 py-1 text-sm", section === s ? "bg-muted font-medium" : "text-muted-foreground")}>
            {s === "posts" ? "Posts and chat" : "People"}
          </button>
        ))}
      </div>
      {section === "people" ? <PeopleView /> : <PostsAndChat onPeople={() => setSection("people")} />}
    </div>
  );
}

/** Topics, posts and each topic's live room (E32-S01, E32-S02). */
function PostsAndChat({ onPeople }: { onPeople: () => void }) {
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
    // a room on a phone: the thread starts right under the row's border (design review)
    <div className={cn(inRoom ? cn(FILL, "max-sm:space-y-0 sm:space-y-4") : "space-y-4")}>
      {moderation?.moderator && (
        <p className={cn("text-right text-sm", inRoom && "max-sm:hidden")}><Link to="/community/reports" className="underline">Community reports</Link></p>
      )}
      {inRoom && (
        <RoomBar topics={topics ?? []} current={current} onTopic={(slug) => { setTopic(slug); if (!slug) setView("posts"); }}
                 onPosts={() => setView("posts")} onPeople={onPeople} />
      )}
      <div role="group" aria-label="Topics" className={cn("flex flex-wrap gap-1.5", inRoom && "max-sm:hidden")}>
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
        <div className={cn("flex flex-wrap items-center justify-between gap-2", inRoom && "max-sm:hidden")}>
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

/**
 * A topic's room on a phone (E58-S05, design review): one sticky row instead of the page's three, so the chat gets the
 * height. The topic's name opens a sheet of the topics (and People); Posts | Chat stays at the right.
 */
function RoomBar({ topics, current, onTopic, onPosts, onPeople }: {
  topics: { slug?: string; name?: string }[]; current: { slug?: string; name?: string };
  onTopic: (slug: string) => void; onPosts: () => void; onPeople: () => void;
}) {
  const [open, setOpen] = useState(false);
  const row = "flex min-h-12 w-full items-center gap-3 px-5 text-left text-base outline-none hover:bg-muted focus-visible:bg-muted";
  const choose = (action: () => void) => () => { setOpen(false); action(); };
  return (
    <div className="sticky top-0 z-10 -mx-4 flex min-h-[52px] items-center justify-between gap-2 border-b bg-background px-4 sm:hidden">
      <button type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}
              className="-ml-2 inline-flex min-h-11 min-w-0 items-center gap-1 rounded-md px-2 text-base font-semibold outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50">
        <span className="truncate">{current.name}</span>
        <span className="sr-only">, change topic</span>
        <ChevronDownIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      </button>
      <div role="group" aria-label="View" className="inline-flex shrink-0 rounded-lg border p-0.5">
        <button type="button" aria-pressed={false} onClick={onPosts} className="min-h-9 rounded-md px-3 text-sm text-muted-foreground">Posts</button>
        <button type="button" aria-pressed className="min-h-9 rounded-md bg-muted px-3 text-sm font-medium">Chat</button>
      </div>
      <BottomSheet open={open} onOpenChange={setOpen} title="Topics" titleVisible data-topics-sheet="">
        <ul>
          {[{ slug: "", name: "Everything" }, ...topics].map((t) => (
            <li key={t.slug}>
              <button type="button" aria-current={t.slug === current.slug || undefined} onClick={choose(() => onTopic(t.slug ?? ""))} className={row}>
                <span className="flex-1">{t.name}</span>
                {t.slug === current.slug && <CheckIcon aria-hidden="true" className="size-4 text-primary" />}
              </button>
            </li>
          ))}
          <li className="mt-1 border-t pt-1">
            <button type="button" onClick={choose(onPeople)} className={row}>
              <UsersRoundIcon aria-hidden="true" className="size-4 text-muted-foreground" />People
            </button>
          </li>
        </ul>
      </BottomSheet>
    </div>
  );
}
