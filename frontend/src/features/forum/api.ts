import { type InfiniteData, type QueryClient, type QueryKey, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { announce } from "@/shared/lib/announce";
import { api } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";
import { useTopic } from "@/shared/realtime/RealtimeProvider";
import { forumKeys } from "./keys";
import { withoutDraft, writeDraft } from "@/shared/chat/placeDrafts";

export type Post = components["schemas"]["PostResponse"];
export type NewPost = components["schemas"]["CreatePostRequest"];
export type Comment = components["schemas"]["CommentResponse"];
export type ReactionOption = components["schemas"]["ReactionOption"];
type ReactionsState = components["schemas"]["ReactionsResponse"];
type PostPage = components["schemas"]["CursorPagePostResponse"];

/**
 * Query keys of this feature (08-frontend §5.1): ["channel", channelId, "posts", { era }], ["channel", channelId,
 * "pinned"], ["feed", clubId, { era }], ["post", postId, "comments"]. A post can sit in its channel's pages, its
 * pinned list and a club feed: changes go to all of them.
 */

/** Newest first, 20 per page; each page carries the cursor of the next (older) one. era = null: every era. */
export function useChannelPosts(channelId: string, era: number | null) {
  return useInfiniteQuery({
    queryKey: forumKeys.posts(channelId, era),
    queryFn: async ({ pageParam }) => (await api.GET("/api/channels/{channelId}/posts", {
      params: { path: { channelId }, query: { era: era ?? undefined, cursor: pageParam, limit: 20 } },
    })).data ?? { items: [] },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    ...CALM,
  });
}

/**
 * CH-1 (#1505): a feed is never read again by itself (coming back to the tab, back online): that reloaded every page
 * and pushed new posts in at the top. The live connection says what changed (useChannelLive) and the reader asks.
 */
const CALM = { refetchOnWindowFocus: false, refetchOnReconnect: false } as const;

/** The club feed (E09-S05): every forum channel of the club the viewer can read, newest first, 20 per page. */
export function useClubFeed(clubId: string, era: number | null) {
  return useInfiniteQuery({
    queryKey: forumKeys.feed(clubId, era),
    queryFn: async ({ pageParam }) => (await api.GET("/api/clubs/{clubId}/feed", {
      params: { path: { clubId }, query: { era: era ?? undefined, cursor: pageParam, limit: 20 } },
    })).data ?? { items: [] },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    ...CALM,
  });
}

/** FUB-1 (#1359 review): the draft a send came from; cleared here, so it goes even if the page was left mid-send. */
type Drafted = { draft?: string };

export function useCreatePost(channelId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (variables: NewPost & Drafted) =>
      (await api.POST("/api/channels/{channelId}/posts", { params: { path: { channelId } }, body: withoutDraft(variables) })).data as Post,
    // The new post must appear on top: reload the channel's pages and the feeds (E10-S01 pushes it to the others).
    // CH-1 (#1505): my own post shows at once, on top, and never as "1 new post"; nothing else is read again, so posts
    // waiting behind the button stay there
    onSuccess: (post, { draft }) => {
      if (draft) writeDraft(draft, "");
      if (!post?.id) return refreshPosts(queryClient, channelId);
      mine.add(post.id);
      insertOwnPost(queryClient, channelId, post);
    },
  });
}

/** The channel's pinned posts in the current era (E09-S04), shown above the others. */
export function usePinnedPosts(channelId: string) {
  return useQuery({
    queryKey: forumKeys.pinned(channelId),
    queryFn: async () => (await api.GET("/api/channels/{channelId}/posts/pinned", { params: { path: { channelId } } })).data ?? [],
    enabled: !!channelId,
  });
}

/** Reloads everywhere a post of this channel may be shown: its pages, its pinned list, the club feeds. */
function refreshPosts(queryClient: QueryClient, channelId: string) {
  return Promise.all([...postKeys(channelId), forumKeys.pinned(channelId)].map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}

export function useEditPost(channelId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ postId, title, body }: { postId: string; title?: string; body: string }) =>
      (await api.PATCH("/api/posts/{postId}", { params: { path: { postId } }, body: { title, body } })).data as Post,
    onSuccess: (post, { postId }) => post ? patchPost(queryClient, channelId, post) : void refreshPost(queryClient, channelId, postId),   // CH-1: in place
  });
}

export function useDeletePost(channelId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (target: string | { postId: string; removal: { reason?: string; note?: string } }) => {
      // #1185: a moderator's removal of someone else's post carries a reason; my own delete doesn't
      const { postId, removal } = typeof target === "string" ? { postId: target, removal: undefined } : target;
      await api.DELETE("/api/posts/{postId}", { params: { path: { postId } }, body: removal });
      return postId;
    },
    onSuccess: (postId) => removeCachedPost(queryClient, channelId, postId),        // CH-1: the rest stays put
  });
}

export function usePinPost(channelId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ postId, pinned }: { postId: string; pinned: boolean }) => {
      const params = { path: { postId } };
      await (pinned ? api.POST("/api/posts/{postId}/pin", { params }) : api.DELETE("/api/posts/{postId}/pin", { params }));
    },
    onSuccess: (_done, { postId }) => refreshPost(queryClient, channelId, postId),
  });
}

/** A post's thread, oldest first, 50 per page; replies come mixed in by time and carry their parentId. */
export function useComments(postId: string) {
  return useInfiniteQuery({
    queryKey: forumKeys.comments(postId),
    queryFn: async ({ pageParam }) => (await api.GET("/api/posts/{postId}/comments", {
      params: { path: { postId }, query: { cursor: pageParam, limit: 50 } },
    })).data ?? { items: [] },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
}

export function useAddComment(postId: string, channelId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (variables: { body: string; parentId?: string } & Drafted) =>
      (await api.POST("/api/posts/{postId}/comments", { params: { path: { postId } }, body: withoutDraft(variables) })).data as Comment,
    onSuccess: (comment, { draft }) => {
      if (draft) writeDraft(draft, "");
      // The post's counter goes up in the cached pages: cheaper than reloading every page of posts.
      if (!countedByPush.has(comment.id ?? "")) {
        postKeys(channelId).forEach((key) => updateCachedItems<PostPage>(queryClient, key, postId,
          (post) => ({ ...post, commentCount: (post.commentCount ?? 0) + 1 })));
      }
      return queryClient.invalidateQueries({ queryKey: forumKeys.comments(postId) });
    },
  });
}

export function useEditComment(postId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ commentId, body }: { commentId: string; body: string }) =>
      (await api.PATCH("/api/comments/{commentId}", { params: { path: { commentId } }, body: { body } })).data as Comment,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: forumKeys.comments(postId) }),
  });
}

export function useDeleteComment(postId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (target: string | { commentId: string; removal: { reason?: string; note?: string } }) => {
      const { commentId, removal } = typeof target === "string" ? { commentId: target, removal: undefined } : target;
      await api.DELETE("/api/comments/{commentId}", { params: { path: { commentId } }, body: removal });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: forumKeys.comments(postId) }),
  });
}

/**
 * Comments whose push has already set their post's count. The push can arrive before the POST's answer: the mutation
 * must not count such a comment a second time.
 */
const countedByPush = new Set<string>();

/** Where a post of this channel may be cached: the channel's pages (every era) and the club feeds. */
const postKeys = (channelId: string): QueryKey[] => [forumKeys.allPosts(channelId), forumKeys.allFeeds];

/** Changes one post or comment wherever it sits in the cached pages under key (every era of a channel, for posts). */
function updateCachedItems<P extends { items?: { id?: string }[] }>(
  queryClient: QueryClient, key: QueryKey, id: string, change: (item: NonNullable<P["items"]>[number]) => NonNullable<P["items"]>[number],
) {
  queryClient.setQueriesData<InfiniteData<P>>({ queryKey: key }, (data) => data && {
    ...data,
    pages: data.pages.map((page) => ({ ...page, items: page.items?.map((item) => item.id === id ? change(item) : item) })),
  });
}

/** The posts of this channel in the cached pages and feeds (a club feed holds other channels' too). */
function cachedPosts(queryClient: QueryClient, channelId: string): Post[] {
  return postKeys(channelId).flatMap((key) => queryClient.getQueriesData<InfiniteData<PostPage>>({ queryKey: key })
    .flatMap(([, data]) => data?.pages.flatMap((page) => page.items ?? []) ?? []))
    .filter((post) => !post.channelId || post.channelId === channelId);
}

/** CH-1 (#1505): a post as it is now, put where it already sits (its pages, feeds and pinned list); nothing moves. */
function patchPost(queryClient: QueryClient, channelId: string, post: Post) {
  if (!post.id) return;
  postKeys(channelId).forEach((key) => updateCachedItems<PostPage>(queryClient, key, post.id ?? "", () => post));
  queryClient.setQueriesData<Post[]>({ queryKey: forumKeys.pinned(channelId) }, (list) => list?.map((item) => item.id === post.id ? post : item));
}

/** An edit, a pin or an unpin: that one post read again and put in place; the pinned strip follows a pin change. */
async function refreshPost(queryClient: QueryClient, channelId: string, postId: string) {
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
function insertOwnPost(queryClient: QueryClient, channelId: string, post: Post) {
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
async function resyncPosts(queryClient: QueryClient, channelId: string) {
  const shown = cachedPosts(queryClient, channelId);
  if (!shown.length) return;                                   // nothing loaded yet: the first load brings it all
  try {
    const page = (await api.GET("/api/channels/{channelId}/posts", { params: { path: { channelId }, query: { limit: 20 } } })).data;
    const newest = shown.reduce((latest, post) => (post.createdAt ?? "") > latest ? post.createdAt ?? "" : latest, "");
    const known = new Set(shown.map((post) => post.id));
    let added = false;
    for (const post of page?.items ?? []) {
      if (!post.id) continue;
      if (known.has(post.id)) patchPost(queryClient, channelId, post);
      else if (!mine.has(post.id) && (post.createdAt ?? "") > newest) {
        waiting.set(channelId, new Set([...(waiting.get(channelId) ?? []), post.id]));
        added = true;
      }
    }
    if (added) waitingChanged();
  } catch {
    // the live connection keeps going; the next resync tries again
  }
}

/** A post gone from every cached page and pinned list that shows it (CH-1: deleted, never a refetch that moves the rest). */
function removeCachedPost(queryClient: QueryClient, channelId: string, id: string) {
  postKeys(channelId).forEach((key) => queryClient.setQueriesData<InfiniteData<PostPage>>({ queryKey: key }, (data) => data && {
    ...data, pages: data.pages.map((page) => ({ ...page, items: page.items?.filter((item) => item.id !== id) })),
  }));
  queryClient.setQueriesData<Post[]>({ queryKey: forumKeys.pinned(channelId) }, (list) => list?.filter((item) => item.id !== id));
}

/**
 * CH-1 (#1505, PT-18): a feed never moves what's being read. Others' new posts wait here, by channel, behind "3 new
 * posts" until the reader asks for them; my own show at once (mine). Module state: a channel's feed and the club feed
 * read the same.
 */
const waiting = new Map<string, Set<string>>();
const mine = new Set<string>();
const waitingListeners = new Set<() => void>();
let waitingVersion = 0;
function waitingChanged() { waitingVersion++; waitingListeners.forEach((listener) => listener()); }
const subscribeWaiting = (listener: () => void) => { waitingListeners.add(listener); return () => { waitingListeners.delete(listener); }; };

/** The new posts waiting in these channels, not yet shown (the feed leaves out any it already holds). */
export function useWaitingPosts(channelIds: readonly string[]): string[] {
  useSyncExternalStore(subscribeWaiting, () => waitingVersion, () => 0);
  return channelIds.flatMap((id) => [...(waiting.get(id) ?? [])]).filter((id) => !mine.has(id));
}

/** The reader asked for them: they're no longer waiting. */
export function clearWaitingPosts(channelIds: readonly string[]) {
  channelIds.forEach((id) => waiting.delete(id));
  waitingChanged();
}

/** The fixed emoji set (GET /api/reactions): it never changes while the app runs. */
export function useReactionOptions() {
  return useQuery({
    queryKey: forumKeys.reactionOptions,
    queryFn: async () => (await api.GET("/api/reactions")).data ?? [],
    staleTime: Infinity,
  });
}

/** What a reaction bar works on: a post (cached in its channel's pages) or a comment (cached in its post's thread). */
export type ReactionTarget = { kind: "post"; id: string; channelId: string } | { kind: "comment"; id: string; postId: string };
type Reacted = { reactionCounts?: Record<string, number>; myReactions?: string[] };

/** The optimistic guess: one more (or one less) for this code, and it is mine (or not). */
function toggled<T extends Reacted>(item: T, code: string, add: boolean): T {
  const counts = { ...item.reactionCounts };
  const next = (counts[code] ?? 0) + (add ? 1 : -1);
  if (next > 0) counts[code] = next;
  else delete counts[code];
  const mine = new Set(item.myReactions);
  if (add) mine.add(code);
  else mine.delete(code);
  return { ...item, reactionCounts: counts, myReactions: [...mine] };
}

/**
 * Toggles a reaction optimistically (08-frontend §5.2): the count changes at once, rolls back if the server refuses,
 * and is replaced by the server's counts when it answers.
 */
export function useToggleReaction(target: ReactionTarget) {
  const queryClient = useQueryClient();
  const keys = target.kind === "post" ? postKeys(target.channelId) : [forumKeys.comments(target.postId)];
  return useMutation({
    // Quick clicks on one target run one after the other, so the server sees them in the order they were made.
    scope: { id: `reaction:${target.kind}:${target.id}` },
    mutationFn: async ({ code, add }: { code: string; add: boolean }) => {
      if (target.kind === "post") {
        const params = { path: { postId: target.id, code } };
        return (add ? await api.PUT("/api/posts/{postId}/reactions/{code}", { params })
          : await api.DELETE("/api/posts/{postId}/reactions/{code}", { params })).data as ReactionsState;
      }
      const params = { path: { commentId: target.id, code } };
      return (add ? await api.PUT("/api/comments/{commentId}/reactions/{code}", { params })
        : await api.DELETE("/api/comments/{commentId}/reactions/{code}", { params })).data as ReactionsState;
    },
    onMutate: async ({ code, add }) => {
      await Promise.all(keys.map((queryKey) => queryClient.cancelQueries({ queryKey })));   // a refetch would undo the guess
      const previous = keys.flatMap((queryKey) => queryClient.getQueriesData({ queryKey }));
      keys.forEach((key) => updateCachedItems<{ items?: (Reacted & { id?: string })[] }>(queryClient, key, target.id,
        (item) => toggled(item, code, add)));
      return { previous };
    },
    onError: (_error, _variables, context) => {
      context?.previous.forEach(([queryKey, data]) => queryClient.setQueryData(queryKey, data));
    },
    onSuccess: (state) => {
      keys.forEach((key) => updateCachedItems<{ items?: (Reacted & { id?: string })[] }>(queryClient, key, target.id,
        (item) => ({ ...item, reactionCounts: state.counts ?? {}, myReactions: state.mine ?? [] })));
    },
  });
}

type LivePayload = { postId?: string; commentId?: string; commentCount?: number; targetType?: string; targetId?: string; counts?: Record<string, number> };

/**
 * A feed listens to its channel (realtime, E10-S01): new posts reload the pages, comment counts and post reactions
 * are written into the cached posts (the channel's and the club feeds'). Pushes carry values, not changes, and a
 * comment whose push came first is not counted again by its own mutation (countedByPush): never twice. An edited,
 * deleted, pinned or unpinned post reloads what shows it: the push holds its ID only (E09-S04).
 */
export function useChannelLive(channelId: string) {
  const queryClient = useQueryClient();
  useTopic<LivePayload>(channelId ? `/topic/channels/${channelId}/posts` : null, ({ type, payload }) => {
    // CH-1 (#1505): someone else's new post waits behind "N new posts"; mine are shown by my own send
    if (type === "post.created") {
      if (payload.postId && !mine.has(payload.postId)) {
        waiting.set(channelId, new Set([...(waiting.get(channelId) ?? []), payload.postId]));
        waitingChanged();
      }
      return;
    }
    // CH-1: a deleted post leaves where it was, the rest staying put; if it held the focus, focus goes on to the next
    if (type === "post.deleted" && payload.postId) {
      const id = payload.postId;
      const card = document.getElementById(`post-${id}`);
      const focused = !!card && card.contains(document.activeElement);
      const row = card?.closest("li");
      const nextCard = focused ? (row?.nextElementSibling ?? row?.previousElementSibling)?.querySelector<HTMLElement>("[id^='post-']") : null;
      removeCachedPost(queryClient, channelId, id);
      const queued = waiting.get(channelId);
      if (queued?.delete(id)) waitingChanged();
      if (focused) {
        announce("That post isn't available.");                // CH-1 (shared-patterns PT-18): a polite status, no toast
        requestAnimationFrame(() => {
          if (!nextCard) return;
          if (!nextCard.hasAttribute("tabindex")) nextCard.setAttribute("tabindex", "-1");
          nextCard.focus();
        });
      }
      return;
    }
    if (type === "post.updated") {                          // an edit, a pin or an unpin: the post stays where it is
      if (payload.postId) void refreshPost(queryClient, channelId, payload.postId);
      return;
    }
    postKeys(channelId).forEach((key) => {
      if (type === "comment.created" && payload.postId && payload.commentCount !== undefined) {
        if (payload.commentId) countedByPush.add(payload.commentId);
        updateCachedItems<PostPage>(queryClient, key, payload.postId, (post) => ({ ...post, commentCount: payload.commentCount }));
      }
      if (type === "reactions.changed" && payload.targetId) {
        updateCachedItems<PostPage>(queryClient, key, payload.targetId, (post) => ({ ...post, reactionCounts: payload.counts ?? {} }));
      }
    });
  }, { resync: () => void resyncPosts(queryClient, channelId) });   // #1084, CH-1: what came before, without moving anything
}

/** For tests: nothing waiting, nothing of mine. */
export function resetWaitingPosts() { waiting.clear(); mine.clear(); waitingChanged(); }

/** An open thread listens to its post: new, edited and deleted comments reload it, comment reactions update their counts. */
export function usePostLive(postId: string) {
  const queryClient = useQueryClient();
  useTopic<LivePayload>(postId ? `/topic/posts/${postId}` : null, ({ type, payload }) => {
    const key = forumKeys.comments(postId);
    if (type === "comment.created" || type === "comment.updated" || type === "comment.deleted") {
      void queryClient.invalidateQueries({ queryKey: key });
    }
    if (type === "reactions.changed" && payload.targetId) {
      updateCachedItems<{ items?: Comment[] }>(queryClient, key, payload.targetId, (comment) => ({ ...comment, reactionCounts: payload.counts ?? {} }));
    }
  }, { resync: () => void queryClient.invalidateQueries({ queryKey: forumKeys.comments(postId) }) });   // #1084
}

export { useForumUnread } from "./unread";

/** Opening (and leaving) a forum channel: everything in it so far is read. */
export function useMarkForumRead() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (channelId: string) => {
      await api.PUT("/api/channels/{channelId}/posts/read", { params: { path: { channelId } } });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["forum-unread"] }),
  });
}

export { forumKeys } from "./keys";
