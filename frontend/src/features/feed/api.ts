import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";
import { preloadMarkdown } from "@/shared/ui/Markdown";

export type FeedItem = components["schemas"]["FeedItem"];
export type FeedPage = components["schemas"]["FeedPage"];
export type ActivitySharing = components["schemas"]["ActivitySharing"];

const feedKeys = {
  feed: ["feed"] as const,
  sharing: ["feed", "sharing"] as const,
};

/** My feed (E30-S02), newest first, 30 at a time; each page asks for what came before the last. */
export function useFeed() {
  return useInfiniteQuery({
    queryKey: feedKeys.feed,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      const page = (await api.GET("/api/me/feed", { params: { query: pageParam ? { before: pageParam } : {} } })).data as FeedPage;
      preloadMarkdown(page?.items?.map((item) => item.excerpt) ?? []);   // E43-S13: the excerpts' renderer, if any need it
      return page;
    },
    getNextPageParam: (last) => last?.nextBefore ?? undefined,
  });
}

/** "Share my activity with friends" (E30-S01), on unless I turn it off. */
export function useActivitySharing() {
  return useQuery({
    queryKey: feedKeys.sharing,
    queryFn: async () => (await api.GET("/api/me/activity-sharing")).data as ActivitySharing,
  });
}

export function useSaveActivitySharing() {
  const queryClient = useQueryClient();
  return useMutation({
    /** Only the fields given change: a PUT without one keeps it as stored. */
    mutationFn: async (change: Partial<Pick<ActivitySharing, "shareWithFriends" | "shareClosedClubJoins">>) =>
      (await api.PUT("/api/me/activity-sharing", { body: change })).data as ActivitySharing,
    onSuccess: (data) => queryClient.setQueryData(feedKeys.sharing, data),
  });
}
