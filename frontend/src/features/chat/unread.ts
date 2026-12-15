import { useQuery } from "@tanstack/react-query";
import { api } from "@/shared/api/client";

/** Unread messages per chat channel of a club. Its own module (the size budget, #1556): every club page's sidebar reads it. */
export function useChatUnread(clubId: string) {
  return useQuery({
    queryKey: ["chat-unread", clubId],
    queryFn: async () => (await api.GET("/api/clubs/{clubId}/chat-unread", { params: { path: { clubId } } })).data ?? [],
    enabled: !!clubId,
  });
}
