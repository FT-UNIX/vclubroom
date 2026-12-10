import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";
import { emojiKeys } from "./keys";

export { emojiKeys };

export type Emoji = components["schemas"]["EmojiView"];
export type EmojiSet = components["schemas"]["EmojiSet"];

/** A club's emoji (E39), or the Community's (clubId null); "" waits. */
export function useEmojiSet(clubId: string | null) {
  return useQuery({
    queryKey: emojiKeys.set(clubId),
    enabled: clubId !== "",
    queryFn: async () => (clubId
      ? (await api.GET("/api/clubs/{clubId}/emoji", { params: { path: { clubId } } })).data
      : (await api.GET("/api/community/emoji")).data) as EmojiSet,
    staleTime: 60_000,
    retry: false,                                    // a club you're not in answers 403: no emoji, nothing to retry
  });
}

export function useAddEmoji(clubId: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: components["schemas"]["NewEmoji"]) => (clubId
      ? (await api.POST("/api/clubs/{clubId}/emoji", { params: { path: { clubId } }, body })).data
      : (await api.POST("/api/community/emoji", { body })).data) as Emoji,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: emojiKeys.set(clubId) }),
  });
}

export function useRemoveEmoji(clubId: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (emojiId: string) => { await api.DELETE("/api/emoji/{emojiId}", { params: { path: { emojiId } } }); },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: emojiKeys.set(clubId) }),
  });
}
