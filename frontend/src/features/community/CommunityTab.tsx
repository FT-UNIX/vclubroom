import { CheckIcon, ChevronDownIcon, UsersRoundIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
// #1431: chat's code loads when Chat is picked, with its own loading and failure states, so a failed load never
// breaks Community (LazyCommunityRoom)
import { CommunityRoom } from "./LazyCommunityRoom";
import { Link, useNavigate } from "@/shared/navigation";
import { cn } from "@/shared/lib/utils";
import { BottomSheet } from "@/shared/ui/BottomSheet";
import { Button, buttonVariants } from "@/shared/ui/button";
import { EmptyState } from "@/shared/ui/EmptyState";
import { TabRow, tabClass } from "@/shared/ui/TabRow";
import { useCommunityModeration, useCommunityPosts, useCommunityWaiting, useTopics } from "./api";
import { FeedEnd, focusNewestPost, NewPostsButton, PostsLoading } from "./feedParts";
import { CommunityComposer } from "./CommunityComposer";
import { CommunityPostCard } from "./CommunityPostCard";
import { PeopleMovedHint } from "./PeopleMovedHint";
import { ErrorState } from "@/shared/ui/ErrorState";
import { FILL, useInChatLayout } from "@/shared/chat";
import { SegmentedControl } from "@/shared/ui/segmented-control";
import { useShortScreen } from "@/shared/lib/visualViewport";
import { isolate } from "@/shared/lib/bidi";
import { useSearchParams } from "@/shared/navigation";
import { toast } from "sonner";



/**
 * The feed's Community tab (E32-S01): everyone's posts, newest first, filtered by topic, with a composer on top. With a
 * topic chosen, Chat opens its live room (E32-S02). The forum only (PM-7, E59-S11): People is /people, in the top bar
 * on a laptop and in Messages on a phone.
 */
const VIEWS = [{ value: "posts", label: "Posts" }, { value: "chat", label: "Chat" }] as const;

export function CommunityTab() {
  const chat = useInChatLayout();                                 // E58-S01: a topic's room fills the height left
  const navigate = useNavigate();
  return (
    // NS-1 (#1728): data-chat-* let theme.css lay a room out like this before React knows it's one
    <div data-chat-fill="room" className={cn("max-w-2xl", chat ? cn(FILL, "w-full max-sm:space-y-0 sm:space-y-4") : "space-y-4")}>
      {!chat && <div data-chat-hide="" className="contents"><PeopleMovedHint /></div>}
      <PostsAndChat onPeople={() => navigate("/people")} />
    </div>
  );
}

/** Topics, posts and each topic's live room (E32-S01, E32-S02). */
function PostsAndChat({ onPeople }: { onPeople: () => void }) {
  const { data: topics } = useTopics();
  const { data: moderation } = useCommunityModeration();
  // #1080: /community?room=<slug>&message=<id> (a restored message's notice) opens that room at that message
  const [params, setParams] = useSearchParams();
  const linkedRoom = params.get("room") ?? "";
  const linkedMessage = Number(params.get("message")) || undefined;
  const [topic, setTopic] = useState(linkedRoom);                 // a slug; "" for every topic
  const [view, setView] = useState<"posts" | "chat">(linkedRoom ? "chat" : "posts");
  const roomGone = useRef(false);
  useEffect(() => {
    if (!linkedRoom || !topics || roomGone.current || topics.some((t) => t.slug === linkedRoom)) return;
    roomGone.current = true;                                      // a room that's gone, or not for them
    toast(linkedMessage ? "This message isn't available." : "This room isn't available.");
    setTopic("");
    setView("posts");
  }, [linkedRoom, linkedMessage, topics]);
  // #1080 (L): once the link has done its work, it leaves the address, so Back, a reload or a copied address doesn't
  // jump again
  const clearLink = useCallback(() => setParams((p) => { p.delete("room"); p.delete("message"); return p; }, { replace: true }), [setParams]);
  useEffect(() => {
    if (linkedRoom && topics && (roomGone.current || !linkedMessage)) clearLink();
  }, [linkedRoom, linkedMessage, topics, clearLink]);
  const [following, setFollowing] = useState(false);              // E32-S07: only people I follow
  const current = topics?.find((t) => t.slug === topic);
  const { data, isPending, isError, refetch, isRefetching, fetchNextPage, hasNextPage, isFetchingNextPage } = useCommunityPosts(topic, following);
  // #1669 (TP-1/TP-2 review): a post once, where it first shows: if the team's pin changes between page 1 and page 2,
  // the post that was pinned comes again further down
  const posts = uniqueById(data?.pages.flatMap((p) => p?.items ?? []) ?? []);
  // CH-1 (#1505): others' new posts wait behind "N new posts"; pressing it shows them and focuses the newest
  const waitingNew = useCommunityWaiting(topic, following, posts);
  const showNew = () => { void refetch().then(focusNewestPost); };
  const inRoom = !!current && view === "chat";
  // TL-08 (#1089): a room on a short screen gets the phone's one-row bar at every width, so the chat keeps the height
  const short = useShortScreen();
  const compact = short ? "hidden" : "max-sm:hidden";
  return (
    // a room on a phone: the thread starts right under the row's border (design review)
    <div className={cn(inRoom ? cn(FILL, short ? "space-y-0" : "max-sm:space-y-0 sm:space-y-4") : "space-y-4")}>
      {moderation?.moderator && (
        <p className={cn("text-right text-sm", inRoom && compact)}><Link to="/community/reports" className="text-link underline underline-offset-4">Community reports</Link></p>
      )}
      {inRoom && (
        <RoomBar topics={topics ?? []} current={current} onTopic={(slug) => { setTopic(slug); if (!slug) setView("posts"); }}
                 onPosts={() => setView("posts")} onPeople={onPeople} everywhere={short} />
      )}
      {/* E59-S03 (design review): topics are underline tabs, as People's are under the same chips; Following is a filter
          on any topic, not a topic, so it's a toggle button after the row: outline while off, the muted fill of a state while on */}
      <TabRow as="div" label="Topics" className={cn(inRoom && compact)}
              end={<Button type="button" size="sm" variant={following ? "secondary" : "outline"} aria-pressed={following} title="Only posts from people you follow"
                           onClick={() => setFollowing((f) => !f)} className="pointer-coarse:h-11">
                     {following ? <CheckIcon aria-hidden="true" /> : <UsersRoundIcon aria-hidden="true" />}Following
                   </Button>}>
        {[{ slug: "", name: "Everything" }, ...(topics ?? [])].map((t) => (
          <li key={t.slug}>
            <button type="button" aria-pressed={topic === t.slug} onClick={() => setTopic(t.slug ?? "")} className={tabClass(topic === t.slug)}>
              {t.name}
            </button>
          </li>
        ))}
      </TabRow>
      {current && (
        <div className={cn("flex flex-wrap items-center justify-between gap-2", inRoom && compact)}>
          <p dir="auto" className="text-sm text-muted-foreground">{current.description}</p>
          <SegmentedControl label="View" value={view} onValueChange={setView} options={VIEWS} />
        </div>
      )}
      {/* One room per topic (#951): its live messages and draft stay its own */}
      {inRoom ? <CommunityRoom key={current.slug} topic={current} target={current.slug === linkedRoom ? linkedMessage : undefined} onArrived={clearLink} /> : (<>
      {/* #1096: an archived topic is read-only: no composer, and no choosing it from the others' */}
      {current?.archived ? <p className="text-sm text-muted-foreground">This topic is archived, so it takes no new posts or reactions.</p> : (
        <CommunityComposer topics={topics?.filter((t) => !t.archived)} topicId={current?.id}
                           placeholder={current ? `Post in ${isolate(current.name)}…` : "What's on your mind?"} />
      )}
      {!isPending && <NewPostsButton count={waitingNew} onShow={showNew} />}
      {isPending ? <PostsLoading /> : isError && !data ? (
        <ErrorState what="the posts" onRetry={refetch} retrying={isRefetching} />
      ) : posts.length === 0 ? (
        // CS-1 (first-run.md)
        following ? (
          <EmptyState icon={UsersRoundIcon} title="Nobody you follow has posted yet."
                      action={<Link to="/people/discover" className={buttonVariants({ variant: "outline" })}>Find people</Link>} />
        ) : (
          <EmptyState icon={UsersRoundIcon} title="No posts yet." description="Say hello to everyone."
                      action={<Button variant="outline" onClick={() => document.querySelector<HTMLElement>('textarea[aria-label="Write a post"]')?.focus()}>Write a post</Button>} />
        )
      ) : (
        <>
          <ul aria-label="Community posts" data-feed-posts="" className="divide-y rounded-xl border">
            {posts.map((post) => <CommunityPostCard key={post.id} post={post} showTopic={!topic} />)}
          </ul>
          {/* #1505 (CH-3): "Show older posts", busy while it loads, then "You're all caught up." */}
          <FeedEnd hasNextPage={!!hasNextPage} loading={isFetchingNextPage} onMore={() => void fetchNextPage()} any={posts.length > 0} />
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
/** everywhere: at every width (a short screen, TL-08), not only on phones. */
function RoomBar({ topics, current, onTopic, onPosts, onPeople, everywhere = false }: {
  topics: { slug?: string; name?: string }[]; current: { slug?: string; name?: string };
  onTopic: (slug: string) => void; onPosts: () => void; onPeople: () => void; everywhere?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const row = "flex min-h-12 w-full items-center gap-3 px-5 text-left text-base outline-hidden hover:bg-muted focus-visible:bg-muted";
  const choose = (action: () => void) => () => { setOpen(false); action(); };
  return (
    // P1728-3 (#1728): at large text the topic takes the row, so its name never breaks letter by letter; Posts | Chat wraps under
    <div className={cn("sticky top-0 z-10 -mx-4 flex min-h-[52px] items-center justify-between gap-2 border-b bg-background px-4 large-text:flex-wrap large-text:py-1", !everywhere && "sm:hidden")}>
      <button type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}
              className="-ml-2 inline-flex min-h-11 min-w-0 items-center gap-1 rounded-md px-2 large-text:basis-full text-base font-semibold outline-hidden hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring">
        <span className="line-clamp-2 break-words">{current.name}</span>
        <span className="sr-only">, change topic</span>
        <ChevronDownIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      </button>
      <SegmentedControl label="View" value="chat" onValueChange={(v) => { if (v === "posts") onPosts(); }} options={VIEWS} />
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

/** The posts in order, each id once (the first time it comes). */
export function uniqueById<T extends { id?: string }>(posts: T[]): T[] {
  const seen = new Set<string>();
  return posts.filter((post) => {
    if (!post.id) return true;
    if (seen.has(post.id)) return false;
    seen.add(post.id);
    return true;
  });
}
