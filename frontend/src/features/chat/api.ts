import { type InfiniteData, type QueryClient, useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import type { components } from "@/shared/api/schema";
import { useTopic } from "@/shared/realtime/RealtimeProvider";
import type { Typist } from "@/shared/realtime/typing";

export type ChatMessage = components["schemas"]["ChatMessageView"];
type ChatPage = components["schemas"]["ChatPage"];

/** Query keys of this feature (08-frontend §5.1): ["channel", channelId, "messages", { era }]. */
export const chatKeys = {
  allMessages: (channelId: string) => ["channel", channelId, "messages"] as const,
  messages: (channelId: string, era: number | null) => ["channel", channelId, "messages", { era }] as const,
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
 * #1688: a push is the same for everyone in the channel, so it never says whose reactions are whose. Its message
 * (created, updated, deleted) carries no reactionCounts or myReactions: a new one starts with none, and an edit or a
 * deletion keeps the ones already held, even from an older server that still sends them (they were the sender's).
 */
function mergePushed(queryClient: QueryClient, channelId: string, pushed: ChatMessage) {
  queryClient.setQueriesData<InfiniteData<ChatPage>>({ queryKey: chatKeys.allMessages(channelId) }, (data) => data && {
    ...data,
    pages: data.pages.map((page) => ({ ...page, items: page.items?.map((m) => m.id === pushed.id
      ? { ...pushed, reactionCounts: m.reactionCounts, myReactions: m.myReactions } : m) })),
  });
}

function setReactions(queryClient: QueryClient, channelId: string, message: ChatMessage) {
  queryClient.setQueriesData<InfiniteData<ChatPage>>({ queryKey: chatKeys.allMessages(channelId) }, (data) => data && {
    ...data,
    pages: data.pages.map((page) => ({ ...page, items: page.items?.map((m) => m.id === message.id
      ? { ...m, reactionCounts: message.reactionCounts ?? {}, myReactions: message.myReactions ?? [] } : m) })),
  });
}

/** When my own reaction's answer last came back, per message: a refetch asked before it is older, and is dropped. */
const ownAnswerAt = new Map<number, number>();

/** When the latest ask for each message went out: an answer to an older one is dropped (the last one wins). */
const lastAskedAt = new Map<number, number>();

/** #1688: message.reactions says only which message changed; its counts and mine come from asking for it as me. */
async function refetchReactions(queryClient: QueryClient, channelId: string, messageId: number) {
  const askedAt = performance.now();
  lastAskedAt.set(messageId, askedAt);
  try {
    const { data } = await api.GET("/api/messages/{messageId}", { params: { path: { messageId } } });
    if (!data || lastAskedAt.get(messageId) !== askedAt) return;           // a newer ask went out: its answer stands
    if ((ownAnswerAt.get(messageId) ?? -1) > askedAt) return;               // my own PUT/DELETE answered since: it stands
    setReactions(queryClient, channelId, data);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return;      // gone or no longer readable: left as it is
  }
}

/** 1688-2: only a message I have on screen (in a loaded page) is worth asking for. */
function isLoaded(queryClient: QueryClient, channelId: string, messageId: number) {
  return queryClient.getQueriesData<InfiniteData<ChatPage>>({ queryKey: chatKeys.allMessages(channelId) })
    .some(([, data]) => data?.pages.some((page) => page.items?.some((m) => m.id === messageId)));
}

/**
 * 1688-1: in a busy channel every reaction would make every reader ask once. A message's first push opens a 300 ms
 * window; the pushes inside it are taken in by the one ask at its end, which sees them all (never pushed back further,
 * so a steady stream still gets one ask per window).
 */
export const REACTIONS_WINDOW_MS = 300;
const waiting = new Map<string, ReturnType<typeof setTimeout>>();
function reactionsChanged(queryClient: QueryClient, channelId: string, messageId: number) {
  const key = `${channelId}:${messageId}`;
  if (waiting.has(key) || !isLoaded(queryClient, channelId, messageId)) return;
  waiting.set(key, setTimeout(() => {
    waiting.delete(key);
    if (isLoaded(queryClient, channelId, messageId)) void refetchReactions(queryClient, channelId, messageId);
  }, REACTIONS_WINDOW_MS));
}

type ReactionsPush = { id?: number; channelId?: string };

/**
 * The room listens to its channel: new messages are appended once, edits and deletions replace theirs (keeping the
 * reactions held, #1688), and a reaction change is asked for again as me. onCreated hears every new message (the room
 * announces other people's to screen readers).
 */
export function useChatLive(channelId: string, onCreated?: (message: ChatMessage) => void,
                            onTyping?: (who: Typist | undefined) => void) {
  const queryClient = useQueryClient();
  useTopic<ChatMessage | ReactionsPush>(channelId ? `/topic/channels/${channelId}/messages` : null, ({ type, payload }) => {
    if (type === "message.created") {
      const message = { ...(payload as ChatMessage), reactionCounts: {}, myReactions: [] };
      addMessage(queryClient, channelId, message);
      onCreated?.(message);
    } else if (type === "message.updated" || type === "message.deleted") {
      mergePushed(queryClient, channelId, payload as ChatMessage);
    } else if (type === "message.reactions") {
      const { id, channelId: of } = payload as ReactionsPush;
      if (typeof id === "number" && (!of || of === channelId)) reactionsChanged(queryClient, channelId, id);
    }                                                          // typing and anything newer: not a message (#1334)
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
    onSuccess: (message, { messageId }) => {
      ownAnswerAt.set(messageId, performance.now());           // #1688: my own answer stands over an older refetch
      if (message) replaceMessage(queryClient, channelId, message);
    },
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
