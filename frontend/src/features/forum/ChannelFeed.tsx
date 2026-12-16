import { HistoryIcon, NewspaperIcon } from "lucide-react";
import { toast } from "sonner";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "@/shared/navigation";
import { buttonVariants } from "@/shared/ui/button";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Skeleton } from "@/shared/ui/skeleton";
import { clearWaitingPosts, useChannelLive, useChannelPosts, useMarkForumRead, usePinnedPosts, useWaitingPosts } from "./api";
import { FeedEnd, focusNewestPost, NewPostsButton, PostsLoading } from "./FeedParts";
import { PostCard } from "./PostCard";
import { PostComposer } from "./PostComposer";
import { ErrorState } from "@/shared/ui/ErrorState";
import { Loading } from "@/shared/ui/Loading";
import { readOnlyLine } from "@/shared/lib/readOnlyLine";

/** What the forum needs from the channel the space module found (ChannelView). */
export interface FeedChannel {
  id?: string;
  canWrite?: boolean;
  /** Archived, rather than only some roles may post (FM-2). */
  archived?: boolean;
  currentEra?: number;
}

/**
 * A forum channel: the composer (if you may write), the pinned posts (E09-S04), then the others, newest first,
 * loading older ones as you scroll. ?era=n shows an earlier era of the club, read-only (BR-15), without pins.
 * ?post=<id>&comment=<id> opens at a post or comment (#981, a notification's link through /posts/:id): older pages load
 * until the post is there, and its card takes it from there.
 */
export function ChannelFeed({ channel }: { channel: FeedChannel }) {
  const [params] = useSearchParams();
  const era = params.get("era") ? Number(params.get("era")) : null;
  const viewingHistory = era !== null && era !== channel.currentEra;
  const { data, isPending, isError, refetch, isRefetching, hasNextPage, fetchNextPage, isFetchingNextPage } = useChannelPosts(channel.id ?? "", era);
  useChannelLive(channel.id ?? "");                         // new posts, counts and reactions as they happen
  // E24-S02: opening the channel reads it, and so does leaving it, unless new posts were still waiting unseen
  // (CH-1: leaving marks read only what was shown)
  const { mutate: markRead } = useMarkForumRead();
  const unseen = useRef(0);
  useEffect(() => {
    if (!channel.id || viewingHistory) return;
    markRead(channel.id);
    return () => { if (unseen.current === 0) markRead(channel.id ?? ""); };
  }, [channel.id, viewingHistory, markRead]);
  // load-state: the pinned strip is extra; the feed is guarded
  const { data: pinned = [] } = usePinnedPosts(viewingHistory ? "" : channel.id ?? "");
  const shownPinned = viewingHistory ? [] : pinned;
  const pinnedIds = new Set(shownPinned.map((post) => post.id));
  useHoldPlace([...pinnedIds].join(","));                        // FC-1: a pin or unpin never moves what's being read
  const posts = (data?.pages.flatMap((page) => page.items ?? []) ?? []).filter((post) => !pinnedIds.has(post.id));
  // CH-1 (#1505): others' new posts wait behind "N new posts"; one already in the list (mine, a refetch) isn't counted
  const loadedIds = new Set([...posts, ...shownPinned].map((post) => post.id));
  const waitingNew = useWaitingPosts(channel.id ? [channel.id] : []).filter((id) => !loadedIds.has(id)).length;
  unseen.current = waitingNew;
  const showNew = () => {
    clearWaitingPosts(channel.id ? [channel.id] : []);
    void refetch().then(focusNewestPost);
  };

  const targetPost = params.get("post");
  const target = { comment: params.get("comment") ?? undefined };
  const targetShown = !!targetPost && [...shownPinned, ...posts].some((post) => post.id === targetPost);
  const gaveUp = useRef(false);
  useEffect(() => {
    if (!targetPost || targetShown || gaveUp.current || isPending || isFetchingNextPage) return;
    if (hasNextPage) void fetchNextPage();                  // older than what's loaded
    else {
      gaveUp.current = true;
      toast("This post isn't available.");                // P981-1: removed and blocked posts aren't deleted
    }
  }, [targetPost, targetShown, isPending, hasNextPage, isFetchingNextPage, fetchNextPage]);
  // P981-2: reaching an older post can take a few pages; after about 1 s the feed says it's still loading
  const seeking = !!targetPost && !targetShown && (isPending || isFetchingNextPage || hasNextPage);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!seeking) return;
    const timer = window.setTimeout(() => setSlow(true), 1000);
    return () => window.clearTimeout(timer);
  }, [seeking]);
  const cardOf = (post: (typeof posts)[number]) => <PostCard post={post} target={post.id === targetPost ? target : undefined} />;

  // Infinite scroll: load the next page when the end of the list comes into view (the button works without it).
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!hasNextPage || !end.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting && !isFetchingNextPage) void fetchNextPage();
    });
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  return (
    <div className="space-y-4">
      {viewingHistory && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-muted/50 p-3 text-sm">
          <span className="flex items-center gap-2"><HistoryIcon className="size-4" aria-hidden="true" /> Era {era}: read-only history.</span>
          <Link to="?" className={buttonVariants({ variant: "outline", size: "sm" })}>Back to era {channel.currentEra}</Link>
        </div>
      )}
      {channel.canWrite && !viewingHistory && channel.id && <PostComposer channelId={channel.id} />}
      {/* FM-2 (#1455): where the composer would be, say why it isn't */}
      {!channel.canWrite && !viewingHistory && <p className="text-sm text-muted-foreground">{readOnlyLine(channel.archived)}</p>}

      {shownPinned.length > 0 && (
        <section aria-labelledby="pinned-heading" className="space-y-3">
          <h2 id="pinned-heading" className="text-sm font-semibold text-muted-foreground">Pinned</h2>
          <ul className="space-y-4">
            {shownPinned.map((post) => <li key={post.id} className="empty:hidden">{cardOf(post)}</li>)}
          </ul>
        </section>
      )}

      {!viewingHistory && <NewPostsButton count={waitingNew} onShow={showNew} />}
      {isPending ? (
        <PostsLoading />
      ) : isError && !data ? (
        <ErrorState what="the posts" onRetry={refetch} retrying={isRefetching} />
      ) : posts.length === 0 && shownPinned.length === 0 ? (
        <EmptyState
          icon={NewspaperIcon}
          title="No posts yet"
          description={channel.canWrite && !viewingHistory ? "Be the first to share something." : undefined}
        />
      ) : (
        <ul data-feed-posts="" className="space-y-4">
          {posts.map((post) => <li key={post.id} className="empty:hidden">{cardOf(post)}</li>)}
        </ul>
      )}

      {seeking && slow && !isPending && (
        <Loading label="Loading older posts…"><Skeleton className="h-24" /></Loading>
      )}
      <div ref={end} />
      {!isPending && !(isError && !data) && (
        <FeedEnd hasNextPage={!!hasNextPage} loading={isFetchingNextPage} onMore={() => void fetchNextPage()} any={posts.length > 0} />
      )}
    </div>
  );
}

/**
 * FC-1 (#1505, CH-1 "How it holds at every width"): the post being read stays where it is on the screen when the
 * pinned strip above it changes (a pin or an unpin). The first post in view is noted as the reader scrolls; after the
 * change, the page scrolls by however far it moved (nothing where the browser's own scroll anchoring held it).
 */
function useHoldPlace(change: string) {
  const held = useRef<{ id: string; top: number } | null>(null);
  useEffect(() => {
    const note = () => {
      const top = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
      const card = [...document.querySelectorAll<HTMLElement>("[data-feed-posts] [id^='post-']")]
        .find((item) => item.getBoundingClientRect().bottom > top);
      held.current = card ? { id: card.id, top: card.getBoundingClientRect().top } : null;
    };
    note();
    window.addEventListener("scroll", note, { passive: true });
    return () => window.removeEventListener("scroll", note);
  }, []);
  useLayoutEffect(() => {
    const was = held.current;
    const card = was && document.getElementById(was.id);
    if (!was || !card) return;
    const by = card.getBoundingClientRect().top - was.top;
    if (Math.abs(by) > 1) window.scrollBy(0, by);
  }, [change]);
}
