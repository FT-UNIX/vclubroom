import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";
import { communityKeys as keys } from "./keys";
import { withoutDraft, writeDraft } from "@/shared/chat/placeDrafts";

export type Topic = components["schemas"]["TopicView"];
export type AdminTopic = components["schemas"]["AdminTopicView"];
export type CommunityPost = components["schemas"]["CommunityPostView"];
export type CommunityPage = components["schemas"]["CommunityPage"];
export type CommunityThread = components["schemas"]["CommunityThread"];

/** Characters and images a community post may have (backend CommunityService). */
export const MAX_LENGTH = 500;
export const MAX_IMAGES = 4;

export function useTopics() {
  return useQuery({
    queryKey: keys.topics,
    queryFn: async () => (await api.GET("/api/community/topics")).data ?? [],
  });
}

/** Posts (not replies), newest first, 30 at a time; topic "" means every topic. */
export function useCommunityPosts(topic: string, following = false) {
  return useInfiniteQuery({
    queryKey: keys.posts(topic, following),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => (await api.GET("/api/community/posts", {
      params: { query: { ...(topic ? { topic } : {}), ...(following ? { following: true } : {}), ...(pageParam ? { before: pageParam } : {}) } },
    })).data as CommunityPage,
    getNextPageParam: (last) => last?.nextBefore ?? undefined,
  });
}

export function useCommunityThread(postId: string) {
  return useQuery({
    queryKey: keys.thread(postId),
    // the client throws ApiError with the status, so the page can tell "isn't available" from a failed load (NX-3)
    queryFn: async () => (await api.GET("/api/community/posts/{postId}", { params: { path: { postId } } })).data as CommunityThread,
    retry: false,
  });
}

export type NewPost = { topicId?: string; body: string; mediaIds: string[]; replyTo?: string; quoteOf?: string };

/** Publish a post or a reply; afterwards the lists and threads are fetched again. */
export function usePublish() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (variables: NewPost & { draft?: string }) => {
      const { data, error } = await api.POST("/api/community/posts", { body: withoutDraft(variables) });
      if (error) throw new Error((error as { detail?: string }).detail ?? "Couldn't post.");
      return data as CommunityPost;
    },
    // FUB-1 (#1359 review): the draft it came from goes here, so leaving the page mid-send still clears it
    onSuccess: (_post, { draft }) => {
      if (draft) writeDraft(draft, "");
      return queryClient.invalidateQueries({ queryKey: keys.all });
    },
  });
}

export function useDeletePost() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (postId: string) => {
      const { error } = await api.DELETE("/api/community/posts/{postId}", { params: { path: { postId } } });
      if (error) throw new Error((error as { detail?: string }).detail ?? "Couldn't delete the post.");   // E47-S06
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.all }),
  });
}

export function useAdminTopics() {
  return useQuery({
    queryKey: keys.adminTopics,
    queryFn: async () => (await api.GET("/api/admin/community/topics")).data ?? [],
  });
}

export function useSaveTopic() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (topic: { id?: string; name?: string; description?: string; position?: number; archived?: boolean }) => {
      const { id, ...body } = topic;
      const { data, error } = id
        ? await api.PATCH("/api/admin/community/topics/{topicId}", { params: { path: { topicId: id } }, body })
        : await api.POST("/api/admin/community/topics", { body });
      if (error) throw new Error((error as { detail?: string }).detail ?? "Couldn't save the topic.");
      return data as AdminTopic;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.all }),
  });
}

export type RoomMessage = components["schemas"]["RoomMessageView"];
export type RoomPage = components["schemas"]["RoomPage"];

/** Characters a room message may have (backend RoomService). */
export const MAX_MESSAGE_LENGTH = 1000;

const roomKey = (slug: string) => ["community", "room", slug] as const;

/** A topic's room history, oldest first per page; older pages come with fetchNextPage (E32-S02). */
export function useRoomHistory(slug: string) {
  return useInfiniteQuery({
    queryKey: roomKey(slug),
    initialPageParam: undefined as number | undefined,
    queryFn: async ({ pageParam }) => (await api.GET("/api/community/topics/{slug}/messages", {
      params: { path: { slug }, query: pageParam ? { before: pageParam } : {} },
    })).data as RoomPage,
    getNextPageParam: (last) => last?.nextBefore ?? undefined,
  });
}

export function useSendRoomMessage(slug: string) {
  return useMutation({
    // E58-S02: with a client nonce, a retry gets the same message back, and the pending row finds its copy.
    mutationFn: async (input: string | { body: string; clientNonce?: string; mediaIds?: string[]; replyToId?: number }) => {
      const message = typeof input === "string" ? { body: input } : input;
      const { data, error } = await api.POST("/api/community/topics/{slug}/messages", { params: { path: { slug } }, body: message });
      if (error) throw new Error((error as { detail?: string }).detail ?? "Couldn't send.");
      return data as RoomMessage;
    },
  });
}

/** E58-S05: rooms get edits and reactions, as in the other chats. Both return the message as I see it. */
export function useEditRoomMessage() {
  return useMutation({
    mutationFn: async ({ messageId, body }: { messageId: number; body: string }) => {
      const { data, error } = await api.PATCH("/api/community/messages/{messageId}", { params: { path: { messageId } }, body: { body } });
      if (error) throw new Error((error as { detail?: string }).detail ?? "Couldn't save the change.");
      return data as RoomMessage;
    },
  });
}

export function useReactToRoomMessage() {
  return useMutation({
    mutationFn: async ({ messageId, emoji, add }: { messageId: number; emoji: string; add: boolean }) => {
      const params = { params: { path: { messageId, emoji } } };
      const { data, error } = add ? await api.PUT("/api/community/messages/{messageId}/reactions/{emoji}", params)
                                  : await api.DELETE("/api/community/messages/{messageId}/reactions/{emoji}", params);
      if (error) throw new Error((error as { detail?: string }).detail ?? "Couldn't react.");
      return data as RoomMessage | undefined;
    },
  });
}

export function useDeleteRoomMessage() {
  return useMutation({
    mutationFn: async (messageId: number) => {
      const { error } = await api.DELETE("/api/community/messages/{messageId}", { params: { path: { messageId } } });
      if (error) throw new Error((error as { detail?: string }).detail ?? "Couldn't delete the message.");   // E47-S06
    },
  });
}

/** Whether I moderate the community (E32-S03): Remove buttons and the reports queue. */
export function useCommunityModeration() {
  return useQuery({
    queryKey: ["community", "moderation"],
    queryFn: async () => ((await api.GET("/api/community/moderation")).data ?? {}) as { moderator?: boolean },
    staleTime: 5 * 60_000,
  });
}

export function useRemovePost() {
  const queryClient = useQueryClient();
  return useMutation({
    // #1080 (MO-14): the reason and note the author is told
    mutationFn: async ({ postId, removal }: { postId: string; removal?: { reason?: string; note?: string } }) => {
      await api.POST("/api/community/posts/{postId}/remove", { params: { path: { postId } }, body: removal ?? {} });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["community"] }),
  });
}

/** #1080 (MO-14): the remover's Undo within 10 s (no reason), or an admin's Restore post… (with one). */
export function useRestorePost() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ postId, reason }: { postId: string; reason?: string }) => {
      await api.POST("/api/community/posts/{postId}/restore", { params: { path: { postId } }, body: reason ? { reason } : undefined });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["community"] }),
  });
}

export function useRemoveRoomMessage() {
  return useMutation({
    mutationFn: async (messageId: number) => {
      const { error } = await api.POST("/api/community/messages/{messageId}/remove", { params: { path: { messageId } } });
      if (error) throw new Error((error as { detail?: string }).detail ?? "Couldn't remove it.");
    },
  });
}

export type Moderator = components["schemas"]["ModeratorView"];

export function useModerators() {
  return useQuery({
    queryKey: ["community", "moderators"],
    queryFn: async () => (await api.GET("/api/admin/community/moderators")).data ?? [],
  });
}

export function useModeratorAction() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (action: { appoint: string } | { dismiss: string }) => {
      const { error } = "appoint" in action
        ? await api.PUT("/api/admin/community/moderators/{login}", { params: { path: { login: action.appoint } } })
        : await api.DELETE("/api/admin/community/moderators/{userId}", { params: { path: { userId: action.dismiss } } });
      if (error) throw new Error((error as { detail?: string }).detail ?? "Couldn't change the moderators.");
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["community", "moderators"] }),
  });
}

/** Adds or removes my reaction (any one emoji, E32-S04) on a community post; the lists and threads refresh. */
export function useReactToPost() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ postId, emoji, add }: { postId: string; emoji: string; add: boolean }) => {
      const params = { params: { path: { postId, emoji } } };
      const { data, error } = add
        ? await api.PUT("/api/community/posts/{postId}/reactions/{emoji}", params)
        : await api.DELETE("/api/community/posts/{postId}/reactions/{emoji}", params);
      if (error) throw new Error((error as { detail?: string }).detail ?? "Couldn't react.");
      return data as CommunityPost;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["community"] }),
  });
}

/** Repost to my followers, or take it back (E32-S08). */
export function useRepost() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ postId, repost }: { postId: string; repost: boolean }) => {
      const params = { params: { path: { postId } } };
      const { data, error } = repost
        ? await api.PUT("/api/community/posts/{postId}/repost", params)
        : await api.DELETE("/api/community/posts/{postId}/repost", params);
      if (error) throw new Error((error as { detail?: string }).detail ?? "Couldn't repost.");
      return data as CommunityPost;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["community"] }),
  });
}

/** #1146 (R3B-18): which of my posts is pinned to my profile, if any (the profile reads the same, by the same key). */
export function useMyPinnedPostId(userId: string | undefined): string | null {
  const { data } = useQuery({
    queryKey: ["community", "pinned", userId ?? ""],
    queryFn: async () => {
      const { data: post } = await api.GET("/api/users/{userId}/pinned-community-post", { params: { path: { userId: userId ?? "" } } });
      return (post ?? null) as CommunityPost | null;
    },
    enabled: !!userId,
  });
  return data?.id ?? null;
}

/** Pins one of my posts to my profile, or unpins (postId null) (E32-S09). */
export function usePinToProfile() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (postId: string | null) => {
      const { error } = await api.PUT("/api/me/pinned-community-post", { body: { postId } });
      if (error) throw new Error((error as { detail?: string }).detail ?? "Couldn't pin it.");
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["community", "pinned"] }),
  });
}

export { communityKeys } from "./keys";
