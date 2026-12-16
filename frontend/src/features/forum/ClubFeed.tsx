import { NewspaperIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import { EmptyState } from "@/shared/ui/EmptyState";
import { clearWaitingPosts, useChannelLive, useClubFeed, useWaitingPosts } from "./api";
import { FeedEnd, focusNewestPost, NewPostsButton, PostsLoading } from "@/shared/ui/feedParts";
import { PostCard } from "./PostCard";
import { ErrorState } from "@/shared/ui/ErrorState";

/** Listens to one channel of the feed (a component, so the feed can listen to as many channels as it shows). */
function ChannelLive({ channelId }: { channelId: string }) {
  useChannelLive(channelId);
  return null;
}

/**
 * The club feed (E09-S05): the latest posts of every forum channel of the club the viewer can read, newest first.
 * era = null: every era; a number: that era only (the History tab), read-only when it is not the current one.
 * channelLabel says where each post was posted (the caller knows the channels: forum does not import spaces).
 */
export function ClubFeed({ clubId, era, channelLabel, empty }: {
  clubId: string;
  era: number | null;
  channelLabel?: (channelId: string) => ReactNode;
  empty?: { title: string; description?: string };
}) {
  const { data, isPending, isError, refetch, isRefetching, hasNextPage, fetchNextPage, isFetchingNextPage } = useClubFeed(clubId, era);
  const posts = data?.pages.flatMap((page) => page.items ?? []) ?? [];
  const channels = [...new Set(posts.map((post) => post.channelId).filter((id): id is string => !!id))];
  // CH-1 (#1505): new posts wait behind "N new posts", as in a channel
  const loadedIds = new Set(posts.map((post) => post.id));
  const waitingNew = useWaitingPosts(channels).filter((id) => !loadedIds.has(id)).length;
  const showNew = () => { clearWaitingPosts(channels); void refetch().then(focusNewestPost); };   // CH-1: to the newest, focused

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
      {channels.map((channelId) => <ChannelLive key={channelId} channelId={channelId} />)}
      {era === null && <NewPostsButton count={waitingNew} onShow={showNew} />}
      {isPending ? (
        <PostsLoading />
      ) : isError && !data ? (
        <ErrorState what="the posts" onRetry={refetch} retrying={isRefetching} />
      ) : posts.length === 0 ? (
        <EmptyState icon={NewspaperIcon} title={empty?.title ?? "No posts yet"} description={empty?.description} />
      ) : (
        <ul data-feed-posts="" className="space-y-4">
          {posts.map((post) => <li key={post.id} className="empty:hidden"><PostCard post={post} context={channelLabel?.(post.channelId ?? "")} /></li>)}
        </ul>
      )}
      <div ref={end} />
      {!isPending && !(isError && !data) && (
        <FeedEnd hasNextPage={!!hasNextPage} loading={isFetchingNextPage} onMore={() => void fetchNextPage()} any={posts.length > 0} />
      )}
    </div>
  );
}
