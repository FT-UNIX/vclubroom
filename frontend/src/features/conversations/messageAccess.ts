import { useQuery } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import { conversationKeys } from "./keys";

/**
 * MD-3 (#1761): whether I may message this person, and why not (FRIENDS_ONLY, NO_SHARED_CLUB), when asked for. Its own
 * module, read by the conversation page only: api.ts sits in every page's first download (the size budget).
 */
export function useMessageAccess(userId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: [...conversationKeys.canMessage(userId ?? ""), "why"],
    queryFn: async () => (await api.GET("/api/users/{userId}/can-message", { params: { path: { userId: userId ?? "" } } })).data as
      { allowed?: boolean; reason?: string | null } | undefined ?? null,
    enabled: enabled && !!userId,
  });
}
