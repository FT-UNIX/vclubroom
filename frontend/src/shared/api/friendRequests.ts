import { useQuery } from "@tanstack/react-query";
import { api } from "./client";
import type { components } from "./schema";

export type FriendRequests = components["schemas"]["FriendRequestsView"];

import { friendRequestsKey } from "./friendRequestsKey";

/** The friends feature's cache key for my requests; the feature invalidates it when one comes, goes or is answered. */
export { friendRequestsKey };

/**
 * My friend requests, both ways (E26). Here rather than in the friends feature because the shell needs the count for
 * People in the nav (E59-S03), and importing the feature from the shell would load its buttons with the first visit.
 */
export function useFriendRequests() {
  return useQuery({
    queryKey: friendRequestsKey,
    queryFn: async () => (await api.GET("/api/me/friend-requests")).data as FriendRequests,
  });
}

/** How many friend requests are waiting for me: the badge on People in the nav (E59-S03). */
export function usePendingFriendRequests(): number {
  const { data } = useFriendRequests();
  return Array.isArray(data?.received) ? data.received.length : 0;
}
