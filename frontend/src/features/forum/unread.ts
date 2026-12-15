import { useQuery } from "@tanstack/react-query";
import { api } from "@/shared/api/client";

/**
 * Unread posts per forum channel of a club (E24-S02); 100 means "99+". Its own module (the size budget, #1556): every
 * club page's sidebar reads it, and it shouldn't bring the whole forum API with it.
 */
export function useForumUnread(clubId: string) {
  return useQuery({
    queryKey: ["forum-unread", clubId],
    queryFn: async () => (await api.GET("/api/clubs/{clubId}/forum-unread", { params: { path: { clubId } } })).data ?? [],
    enabled: !!clubId,
  });
}
