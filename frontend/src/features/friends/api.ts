import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";

export type Friendship = components["schemas"]["FriendshipView"];
export type FriendRequests = components["schemas"]["FriendRequestsView"];
export type Friend = components["schemas"]["FriendView"];

const friendKeys = {
  all: ["friends"] as const,
  list: ["friends", "list"] as const,
  requests: ["friends", "requests"] as const,
  with: (userId: string) => ["friends", "with", userId] as const,
};

/** Where I stand with someone (E26-S01): NONE, REQUESTED, RECEIVED or FRIENDS. */
export function useFriendship(userId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: friendKeys.with(userId ?? ""),
    queryFn: async () => (await api.GET("/api/users/{userId}/friendship", { params: { path: { userId: userId ?? "" } } })).data as Friendship,
    enabled: enabled && !!userId,
  });
}

export function useFriends() {
  return useQuery({
    queryKey: friendKeys.list,
    queryFn: async () => (await api.GET("/api/me/friends")).data ?? [],
  });
}

export function useFriendRequests() {
  return useQuery({
    queryKey: friendKeys.requests,
    queryFn: async () => (await api.GET("/api/me/friend-requests")).data as FriendRequests,
  });
}

type Action =
  | { kind: "send"; userId: string }
  | { kind: "accept" | "decline" | "cancel"; requestId: string }
  | { kind: "unfriend"; userId: string };

/** Every friend action; afterwards each list and friendship is fetched again. */
export function useFriendAction() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (action: Action) => {
      switch (action.kind) {
        case "send":
          await api.POST("/api/me/friend-requests", { body: { userId: action.userId } });
          break;
        case "accept":
          await api.POST("/api/me/friend-requests/{requestId}/accept", { params: { path: { requestId: action.requestId } } });
          break;
        case "decline":
          await api.POST("/api/me/friend-requests/{requestId}/decline", { params: { path: { requestId: action.requestId } } });
          break;
        case "cancel":
          await api.DELETE("/api/me/friend-requests/{requestId}", { params: { path: { requestId: action.requestId } } });
          break;
        case "unfriend":
          await api.DELETE("/api/me/friends/{userId}", { params: { path: { userId: action.userId } } });
          break;
      }
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: friendKeys.all }),
  });
}

export type FollowStats = components["schemas"]["FollowStats"];

/** Someone's followers and following, and whether I follow them (E32-S07). */
export function useFollowStats(userId: string | undefined) {
  return useQuery({
    queryKey: ["follows", userId ?? ""],
    queryFn: async () => (await api.GET("/api/users/{userId}/follow", { params: { path: { userId: userId ?? "" } } })).data as FollowStats,
    enabled: !!userId,
  });
}

export function useFollow(userId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (follow: boolean) => {
      const params = { params: { path: { userId } } };
      const { data, error } = follow ? await api.PUT("/api/users/{userId}/follow", params) : await api.DELETE("/api/users/{userId}/follow", params);
      if (error) throw new Error((error as { detail?: string }).detail ?? "Couldn't change that.");
      return data as FollowStats;
    },
    onSuccess: (data) => {
      queryClient.setQueryData(["follows", userId], data);
      void queryClient.invalidateQueries({ queryKey: ["community", "posts"] });
    },
  });
}

export type FollowList = components["schemas"]["FollowList"];
export type FollowEntry = NonNullable<FollowList["items"]>[number];
export type FollowVisibility = "EVERYONE" | "FOLLOWED" | "ONLY_ME";

/** Someone's followers or who they follow (E42-S07), 30 at a time, newest first; q filters by name or handle. */
export function useFollowList(userId: string | undefined, kind: "followers" | "following", q: string) {
  return useInfiniteQuery({
    queryKey: ["follow-list", userId ?? "", kind, q],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      const init = { params: { path: { userId: userId ?? "" }, query: { ...(pageParam ? { before: pageParam } : {}), ...(q ? { q } : {}) } } };
      const { data } = kind === "followers"
        ? await api.GET("/api/users/{userId}/followers", init)
        : await api.GET("/api/users/{userId}/following", init);
      return data as FollowList;
    },
    getNextPageParam: (last) => last?.nextBefore ?? undefined,
    enabled: !!userId,
    retry: false,
  });
}

/** "Remove follower" (E42-S07): no block, no notification. */
export function useRemoveFollower() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (userId: string) => {
      await api.DELETE("/api/me/followers/{userId}", { params: { path: { userId } } });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["follow-list"] });
      void queryClient.invalidateQueries({ queryKey: ["follows"] });
    },
  });
}

/** Who can see my followers and who I follow, and the counts (E42-S08). */
export function useFollowPrivacy() {
  return useQuery({
    queryKey: ["follow-privacy"],
    queryFn: async () => ((await api.GET("/api/me/follow-privacy")).data?.visibility ?? "EVERYONE") as FollowVisibility,
  });
}

export function useChooseFollowPrivacy() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (visibility: FollowVisibility) => {
      const { data, error } = await api.PUT("/api/me/follow-privacy", { body: { visibility } });
      if (error) throw new Error((error as { detail?: string }).detail ?? "Couldn't save that.");
      return (data?.visibility ?? visibility) as FollowVisibility;
    },
    onSuccess: (data) => queryClient.setQueryData(["follow-privacy"], data),
  });
}
