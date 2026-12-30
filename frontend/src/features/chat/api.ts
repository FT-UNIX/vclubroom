import { type InfiniteData, type QueryClient, useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";
import { useTopic } from "@/shared/realtime/RealtimeProvider";
import type { Typist } from "@/shared/realtime/typing";

export type ChatMessage = components["schemas"]["ChatMessageView"];
type ChatPage = components["schemas"]["ChatPage"];

/** Query keys of this feature (08-frontend §5.1): ["channel", channelId, "messages", { era }]. */
export const chatKeys = {
  allMessages: (channelId: string) => ["channel", channelId, "messages"] as const,
  messages: (channelId: string, era: number | null) => ["channel", channelId, "messages", { era }] as const,
  /** #1125: the view opened at one message (a report's Open link); apart from "messages", so live appends skip it. */
  around: (channelId: string, era: number | null, target: number) => ["channel", channelId, "around", { era, target }] as const,
};

/** Pages of 50, the newest page first; each page is oldest first inside. */
export function useChatMessages(channelId: string, era: number | null) {
  return useInfiniteQuery({
    queryKey: chatKeys.messages(channelId, era),
    queryFn: async ({ pageParam }) => (await api.GET("/api/channels/{channelId}/messages", {
      params: { path: { channelId }, query: { before: pageParam, era: era ?? undefined, limit: 50 } },
    })).data ?? { items: [] },
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (lastPage) => lastPage.nextBefore ?? undefined,
  });
}

/**
 * #1125 (a report's Open link, /c/…/{channel}?message=<id>): the messages around one. It starts with the page ending at
 * it (before = id + 1), goes older by nextBefore as the normal view does, and newer by `after` (after = id, then
 * nextAfter), each page oldest first. Kept apart from the live view: nothing is appended to it; Jump to latest leaves it.
 */
type AroundParam = { before?: number; after?: number };
export function useChatMessagesAround(channelId: string, era: number | null, target: number | undefined) {
  return useInfiniteQuery({
    queryKey: chatKeys.around(channelId, era, target ?? 0),
    queryFn: async ({ pageParam }: { pageParam: AroundParam }) => (await api.GET("/api/channels/{channelId}/messages", {
      params: { path: { channelId }, query: { ...pageParam, era: era ?? undefined, limit: 50 } },
    })).data ?? { items: [] },
    initialPageParam: { before: (target ?? 0) + 1 } as AroundParam,
    getNextPageParam: (last): AroundParam | undefined => (last.nextBefore ? { before: last.nextBefore } : undefined),
    // newer: from the first page, everything after the message; then on from the newest loaded
    getPreviousPageParam: (first, _all, firstParam): AroundParam | undefined =>
      firstParam.after === undefined ? { after: target } : first.nextAfter ? { after: first.nextAfter } : undefined,
    enabled: !!channelId && !!target,
    retry: false,
    staleTime: Infinity,
  });
}

/** Adds a message to the newest page unless it is there already (by id, or by nonce for my own). */
function addMessage(queryClient: QueryClient, channelId: string, message: ChatMessage) {
  queryClient.setQueriesData<InfiniteData<ChatPage>>({ queryKey: chatKeys.allMessages(channelId) }, (data) => {
    if (!data || data.pages.length === 0) return data;
    const known = data.pages.some((page) => page.items?.some((m) => m.id === message.id || (!!message.clientNonce && m.clientNonce === message.clientNonce)));
    if (known) return data;
    const [newest, ...older] = data.pages;
    return { ...data, pages: [{ ...newest, items: [...(newest?.items ?? []), message] }, ...older] };
  });
}

function replaceMessage(queryClient: QueryClient, channelId: string, message: ChatMessage) {
  queryClient.setQueriesData<InfiniteData<ChatPage>>({ queryKey: chatKeys.allMessages(channelId) }, (data) => data && {
    ...data,
    pages: data.pages.map((page) => ({ ...page, items: page.items?.map((m) => m.id === message.id ? message : m) })),
  });
}

/**
 * The room listens to its channel: new messages are appended once, edits and deletions replace theirs.
 * onCreated hears every new message (the room announces other people's to screen readers).
 */
export function useChatLive(channelId: string, onCreated?: (message: ChatMessage) => void,
                            onTyping?: (who: Typist | undefined) => void) {
  const queryClient = useQueryClient();
  useTopic<ChatMessage>(channelId ? `/topic/channels/${channelId}/messages` : null, ({ type, payload }) => {
    if (type === "message.created") {
      addMessage(queryClient, channelId, payload);
      onCreated?.(payload);
    } else if (type !== "typing") {                            // an older server's typing here isn't a message (#1334)
      replaceMessage(queryClient, channelId, payload);
    }
  }, {
    // #1084 (LU-20): once listening, ask again, for what was sent between the first load and the subscription
    resync: () => void queryClient.invalidateQueries({ queryKey: chatKeys.allMessages(channelId) }),
  });
  // E40-S01, #1334: who's typing comes on my own queue, so the server can leave out people across a block either way
  useTopic<{ channelId?: string; user?: Typist }>(channelId && onTyping ? "/user/queue/chat" : null, ({ type, payload }) => {
    if (type === "chat.typing" && payload?.channelId === channelId) onTyping?.(payload.user);
  });
}

/** POST with the nonce; a retry with the same nonce gets the same message back (never a second one). */
export function useSendMessage(channelId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (message: { body: string; mediaIds: string[]; clientNonce: string; replyToId?: number }) =>
      (await api.POST("/api/channels/{channelId}/messages", { params: { path: { channelId } }, body: message })).data as ChatMessage,
    onSuccess: (message) => addMessage(queryClient, channelId, message),
  });
}

/** The author changes their message; everyone else gets the new text by push. */
export function useEditMessage(channelId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ messageId, body }: { messageId: number; body: string }) =>
      (await api.PATCH("/api/messages/{messageId}", { params: { path: { messageId } }, body: { body } })).data as ChatMessage,
    onSuccess: (message) => replaceMessage(queryClient, channelId, message),
  });
}

/** The author or a moderator; the message stays as "Message deleted." (BR-16). */
export function useDeleteMessage(channelId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (messageId: number) =>
      (await api.DELETE("/api/messages/{messageId}", { params: { path: { messageId } } })).data as ChatMessage,
    onSuccess: (message) => replaceMessage(queryClient, channelId, message),
  });
}

/** E58-S05 (U-32): club chat has reactions too; mine added or taken back, the message comes back as I see it. */
export function useReactToChatMessage(channelId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ messageId, emoji, add }: { messageId: number; emoji: string; add: boolean }) => {
      const params = { params: { path: { messageId, emoji } } };
      return (add ? await api.PUT("/api/messages/{messageId}/reactions/{emoji}", params)
                  : await api.DELETE("/api/messages/{messageId}/reactions/{emoji}", params)).data as ChatMessage | undefined;
    },
    onSuccess: (message) => { if (message) replaceMessage(queryClient, channelId, message); },
  });
}

/** Unread messages per chat channel of a club, and where I stopped reading (E24-S02); 100 means "99+". */
export { useChatUnread } from "./unread";

/** Opening (and leaving) a chat channel: read up to the last message shown (#376), or its latest when none is known yet. */
export function useMarkChatRead() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ channelId, lastSeenMessageId }: { channelId: string; lastSeenMessageId?: number }) => {
      await api.PUT("/api/channels/{channelId}/messages/read", { params: { path: { channelId } }, body: { lastSeenMessageId } });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["chat-unread"] }),
  });
}
