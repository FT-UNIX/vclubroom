import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import { forumKeys } from "./keys";
import { type Post, postKeys, updateCachedItems } from "./api";

/*
 * CH-1 (#1505): changing what's shown in place, never reading every page again. Loaded on first use (a push, a send):
 * none of it is needed for a feed's first screen (the size budget).
 */
type PostPage = { items?: Post[]; nextCursor?: string };

/** The posts of this channel in the cached pages and feeds (a club feed holds other channels' too). */
function cachedPosts(queryClient: QueryClient, channelId: string): Post[] {
  return postKeys(channelId).flatMap((key) => queryClient.getQueriesData<InfiniteData<PostPage>>({ queryKey: key })
    .flatMap(([, data]) => data?.pages.flatMap((page) => page.items ?? []) ?? []))
    .filter((post) => !post.channelId || post.channelId === channelId);
}

/** CH-1 (#1505): a post as it is now, put where it already sits (its pages, feeds and pinned list); nothing moves. */
export function patchPost(queryClient: QueryClient, channelId: string, post: Post) {
  if (!post.id) return;
  postKeys(channelId).forEach((key) => updateCachedItems<PostPage>(queryClient, key, post.id ?? "", () => post));
  queryClient.setQueriesData<Post[]>({ queryKey: forumKeys.pinned(channelId) }, (list) => list?.map((item) => item.id === post.id ? post : item));
}

/** An edit, a pin or an unpin: that one post read again and put in place; the pinned strip follows a pin change. */
export async function refreshPost(queryClient: QueryClient, channelId: string, postId: string) {
  try {
    const post = (await api.GET("/api/posts/{postId}", { params: { path: { postId } } })).data as Post | undefined;
    if (!post) return;
    const was = cachedPosts(queryClient, channelId).find((item) => item.id === postId);
    patchPost(queryClient, channelId, post);
    if (!was || was.pinned !== post.pinned) void queryClient.invalidateQueries({ queryKey: forumKeys.pinned(channelId) });
  } catch {
    // gone or not readable any more: its post.deleted, or the next resync, says so
  }
}

/** CH-1 (#1505): my new post on top of the first page wherever the channel's current posts are shown. */
export function insertOwnPost(queryClient: QueryClient, channelId: string, post: Post) {
  const keys = [...queryClient.getQueriesData<InfiniteData<PostPage>>({ queryKey: forumKeys.posts(channelId, null) }),
    ...queryClient.getQueriesData<InfiniteData<PostPage>>({ queryKey: forumKeys.feed(post.clubId ?? "", null) })];
  for (const [key, data] of keys) {
    if (!data?.pages.length || data.pages.some((page) => page.items?.some((item) => item.id === post.id))) continue;
    const [first, ...rest] = data.pages;
    queryClient.setQueryData<InfiniteData<PostPage>>(key, { ...data, pages: [{ ...first, items: [post, ...(first?.items ?? [])] }, ...rest] });
  }
}

/**
 * CH-1 (#1505): after a gap (a reconnect, the first subscription), what changed is read without moving anything: posts
 * already shown are updated where they are, and newer ones join those waiting behind "N new posts".
 */
export async function resyncPosts(queryClient: QueryClient, channelId: string, isMine: (id: string) => boolean,
                                  queue: (ids: string[]) => void) {
  const shown = cachedPosts(queryClient, channelId);
  if (!shown.length) return;                                   // nothing loaded yet: the first load brings it all
  try {
    const page = (await api.GET("/api/channels/{channelId}/posts", { params: { path: { channelId }, query: { limit: 20 } } })).data;
    const newest = shown.reduce((latest, post) => (post.createdAt ?? "") > latest ? post.createdAt ?? "" : latest, "");
    const known = new Set(shown.map((post) => post.id));
    const newer: string[] = [];
    for (const post of page?.items ?? []) {
      if (!post.id) continue;
      if (known.has(post.id)) patchPost(queryClient, channelId, post);
      else if (!isMine(post.id) && (post.createdAt ?? "") > newest) newer.push(post.id);
    }
    if (newer.length) queue(newer);
  } catch {
    // the live connection keeps going; the next resync tries again
  }
}
