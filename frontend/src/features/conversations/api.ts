import { type InfiniteData, type QueryClient, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { type Typist, useTypingSignal, useTypists } from "@/shared/realtime/typing";
import { api } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";
import { useTopic } from "@/shared/realtime/RealtimeProvider";
import { conversationKeys } from "./keys";
import { useAsServerRendered } from "@/shared/api/serverSeeds";

export type Conversation = components["schemas"]["ConversationView"];
export type DirectMessage = components["schemas"]["DirectMessageView"];
export type MessagingSettings = components["schemas"]["MessagingSettings"];

/** My conversations, the most recently active first (E27-S02). */
export function useConversations(enabled = true) {
  return useAsServerRendered(useQuery({                    // shared with the shell's Messages badge (#834)
    queryKey: conversationKeys.list,
    queryFn: async () => (await api.GET("/api/conversations")).data ?? [],
    enabled,
  }), conversationKeys.list);
}

/** How many of my conversations have unread messages: the Messages badge (PM-1, E59-S10), not the messages in them. */
export function useUnreadConversations(enabled = true): number {
  const { data } = useConversations(enabled);
  return (Array.isArray(data) ? data : []).filter((c) => (c.unread ?? 0) > 0).length;
}

export function useConversation(id: string) {
  return useQuery({
    queryKey: conversationKeys.one(id),
    queryFn: async () => (await api.GET("/api/conversations/{conversationId}", { params: { path: { conversationId: id } } })).data as Conversation,
    enabled: !!id,
    retry: false,
  });
}

/** Pages of 50, oldest first within a page; the next page is older (before its first message). */
export function useDirectMessages(id: string) {
  return useInfiniteQuery({
    queryKey: conversationKeys.messages(id),
    queryFn: async ({ pageParam }) => (await api.GET("/api/conversations/{conversationId}/messages", {
      params: { path: { conversationId: id }, query: pageParam ? { before: pageParam } : {} },
    })).data ?? [],
    initialPageParam: 0,
    // E58-S02: at least 50, not exactly: new messages are added to the newest page, which can then hold more than 50
    getNextPageParam: (page) => (page.length >= 50 ? page[0]?.id : undefined),
    enabled: !!id,
  });
}

/** Everything in one place, in time order: the pages come newest first. */
export function flatten(data: InfiniteData<DirectMessage[]> | undefined): DirectMessage[] {
  return data ? [...data.pages].reverse().flat() : [];
}

/** A new message goes at the end of the newest page once, whether the POST's answer or the push brings it first. */
function addDirectMessage(queryClient: QueryClient, id: string, message: DirectMessage) {
  queryClient.setQueryData<InfiniteData<DirectMessage[]>>(conversationKeys.messages(id), (data) => {
    if (!data) return data;
    const known = data.pages.some((page) => page.some((m) => m.id === message.id || (!!message.clientNonce && m.clientNonce === message.clientNonce)));
    if (known) return data;
    const [newest, ...older] = data.pages;
    return { ...data, pages: [[...(newest ?? []), message], ...older] };
  });
}

/**
 * Live (E27-S01): new, edited and deleted messages arrive on my own queue for every conversation I'm in. The open
 * conversation updates in place; the list and its unread counts are fetched again.
 */
export function useConversationsLive() {
  const queryClient = useQueryClient();
  useTopic<DirectMessage>("/user/queue/conversations", ({ type, payload }) => {
    const id = payload?.conversationId;
    if (type === "conversation.typing") return;               // E40-S01: the open conversation shows it (useConversationTyping)
    if (type === "conversation.invited") {                    // PF-2 (#1203): a group wants me back; the list's invites ask again
      void queryClient.invalidateQueries({ queryKey: [...conversationKeys.list, "invites"] });
      return;
    }
    if (id && type === "conversation.updated") {             // people or name changed (E27-S03): fetch it again
      void queryClient.invalidateQueries({ queryKey: conversationKeys.one(id) });
    } else if (id) {
      if (type === "message.created") addDirectMessage(queryClient, id, payload);
      else queryClient.setQueryData<InfiniteData<DirectMessage[]>>(conversationKeys.messages(id), (data) => data && {
        ...data, pages: data.pages.map((page) => page.map((m) => (m.id === payload.id ? payload : m))),
      });
      void queryClient.invalidateQueries({ queryKey: conversationKeys.one(id) });
    }
    void queryClient.invalidateQueries({ queryKey: conversationKeys.list });
  }, {
    // E43-S06: once listening, the list asks again; #1084 (LU-20): so does an open conversation's thread, for messages
    // sent between its first load and the subscription (a deep link, a notification tap, a server-rendered page)
    resync: () => {
      void queryClient.invalidateQueries({ queryKey: conversationKeys.list });
      void queryClient.invalidateQueries({ queryKey: ["conversations", "messages"] });
    },
  });
}

/**
 * E40-S01: who's typing in this conversation, from my queue; their message ends it. With the signal to send while I
 * type (at most every 3 s).
 */
export function useConversationTyping(id: string, myId: string | undefined) {
  const typists = useTypists(myId);
  useTopic<{ conversationId?: string; user?: Typist; author?: Typist }>("/user/queue/conversations", ({ type, payload }) => {
    if (payload?.conversationId !== id) return;
    if (type === "conversation.typing") typists.typing(payload.user);
    else if (type === "message.created") typists.stopped(payload.author?.id);
  });
  const signal = useTypingSignal(useCallback(() => {
    void api.POST("/api/conversations/{conversationId}/typing", { params: { path: { conversationId: id } } }).catch(() => undefined);
  }, [id]));
  return { names: typists.names, typed: signal.typed, stop: signal.stop };
}

/** One person: our direct conversation. Several (E27-S03): a new group, with an optional name. */
export function useStartConversation() {
  return useMutation({
    mutationFn: async ({ userIds, title }: { userIds: string[]; title?: string }) =>
      (await api.POST("/api/conversations", { body: { userIds, title } })).data as Conversation,
  });
}

/** Group changes (E27-S03): add someone, remove someone (or myself: leave), rename; E38-S04: picture, description. */
export function useGroupAction(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (action: { kind: "add" | "remove"; userId: string } | { kind: "rename"; title: string }
      | { kind: "picture"; mediaId: string | null } | { kind: "describe"; description: string }) => {
      if (action.kind === "picture") {
        await api.PUT("/api/conversations/{conversationId}/picture", { params: { path: { conversationId: id } }, body: { mediaId: action.mediaId } });
      } else if (action.kind === "describe") {
        await api.PUT("/api/conversations/{conversationId}/description", { params: { path: { conversationId: id } }, body: { description: action.description } });
      } else if (action.kind === "rename") {
        await api.PATCH("/api/conversations/{conversationId}", { params: { path: { conversationId: id } }, body: { title: action.title } });
      } else if (action.kind === "add") {
        // PF-2 (#1203): someone who left is invited, not added; the answer lists them under `invited`
        return (await api.POST("/api/conversations/{conversationId}/participants", { params: { path: { conversationId: id } }, body: { userId: action.userId } })).data;
      } else {
        await api.DELETE("/api/conversations/{conversationId}/participants/{userId}", { params: { path: { conversationId: id, userId: action.userId } } });
      }
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: conversationKeys.one(id) });
      void queryClient.invalidateQueries({ queryKey: conversationKeys.messages(id) });
      void queryClient.invalidateQueries({ queryKey: conversationKeys.list });
    },
  });
}

export function useSendDirectMessage(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    // E38-S01: a reply names the message it answers.
    // E58-S02: with a client nonce, a retry gets the same message back, and the pending row finds its copy.
    mutationFn: async (input: string | { body: string; replyToId?: number; mediaIds?: string[]; clientNonce?: string }) => {
      const message = typeof input === "string" ? { body: input } : input;
      return (await api.POST("/api/conversations/{conversationId}/messages", {
        params: { path: { conversationId: id } }, body: message,
      })).data as DirectMessage;
    },
    onSuccess: (message) => {
      if (message?.id !== undefined) addDirectMessage(queryClient, id, message);
      else void queryClient.invalidateQueries({ queryKey: conversationKeys.messages(id) });
      void queryClient.invalidateQueries({ queryKey: conversationKeys.list });
    },
  });
}

export function useChangeDirectMessage(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ messageId, body }: { messageId: number; body?: string }) => {
      if (body === undefined) await api.DELETE("/api/conversation-messages/{messageId}", { params: { path: { messageId } } });
      else await api.PATCH("/api/conversation-messages/{messageId}", { params: { path: { messageId } }, body: { body } });
    },
    // returned, so a delete with Undo resolves once the refetch dropped the message
    onSuccess: () => queryClient.invalidateQueries({ queryKey: conversationKeys.messages(id) }),
  });
}

/** E38-S01: my reaction on a message, added or taken back; the message comes back as I see it. */
export function useReactToDirectMessage(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ messageId, emoji, add }: { messageId: number; emoji: string; add: boolean }) => {
      const params = { params: { path: { messageId, emoji } } };
      return (add ? await api.PUT("/api/conversation-messages/{messageId}/reactions/{emoji}", params)
                  : await api.DELETE("/api/conversation-messages/{messageId}/reactions/{emoji}", params)).data as DirectMessage;
    },
    onSuccess: (updated) => {
      if (!updated) return;
      queryClient.setQueryData<InfiniteData<DirectMessage[]>>(conversationKeys.messages(id), (data) => data && ({
        ...data, pages: data.pages.map((page) => page.map((m) => (m.id === updated.id ? updated : m))),
      }));
    },
  });
}

/** Where I stopped reading: the last message shown to me. */
export function useMarkConversationRead(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (lastSeenMessageId: number) => {
      await api.PUT("/api/conversations/{conversationId}/read", { params: { path: { conversationId: id } }, body: { lastSeenMessageId } });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: conversationKeys.list });
      void queryClient.invalidateQueries({ queryKey: conversationKeys.one(id) });
    },
  });
}

export function useCanMessage(userId: string | undefined) {
  return useQuery({
    queryKey: conversationKeys.canMessage(userId ?? ""),
    queryFn: async () => (await api.GET("/api/users/{userId}/can-message", { params: { path: { userId: userId ?? "" } } })).data?.allowed === true,
    enabled: !!userId,
  });
}

/** MD-3 (#1761): whether I may message this person, and why not (FRIENDS_ONLY, NO_SHARED_CLUB), when asked for. */
export function useMessageAccess(userId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: [...conversationKeys.canMessage(userId ?? ""), "why"],
    queryFn: async () => (await api.GET("/api/users/{userId}/can-message", { params: { path: { userId: userId ?? "" } } })).data as
      { allowed?: boolean; reason?: string | null } | undefined ?? null,
    enabled: enabled && !!userId,
  });
}

export function useMessagingSettings() {
  return useQuery({
    queryKey: conversationKeys.settings,
    queryFn: async () => (await api.GET("/api/me/messaging")).data as MessagingSettings,
  });
}

export function useSaveMessagingSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (fromClubMembers: boolean) => (await api.PUT("/api/me/messaging", { body: { fromClubMembers } })).data as MessagingSettings,
    onSuccess: (data) => queryClient.setQueryData(conversationKeys.settings, data),
  });
}

export { conversationKeys } from "./keys";

export type ConversationInvite = components["schemas"]["ConversationInvite"];

/** PF-2 (#1203): groups that invited me ("Ana invited you to Study 02."). */
export function useConversationInvites(enabled = true) {
  return useQuery({
    queryKey: [...conversationKeys.list, "invites"],
    queryFn: async () => (await api.GET("/api/conversations/invites")).data ?? [],
    enabled,
  });
}

/** Join or No thanks. Declining twice pauses that group's invites for 30 days; whoever invited isn't told. */
export function useAnswerInvite() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ inviteId, join }: { inviteId: string; join: boolean }) => join
      ? (await api.POST("/api/conversations/invites/{inviteId}/join", { params: { path: { inviteId } } })).data as Conversation
      : (await api.POST("/api/conversations/invites/{inviteId}/decline", { params: { path: { inviteId } } }), undefined),
    onSettled: () => queryClient.invalidateQueries({ queryKey: conversationKeys.list }),
  });
}
