import { useQuery } from "@tanstack/react-query";
import { api } from "./client";
import type { components } from "./schema";

export type FriendRequests = components["schemas"]["FriendRequestsView"];

import { friendRequestsKey } from "./friendRequestsKey";
import { useAsServerRendered } from "./serverSeeds";

/** The friends feature's cache key for my requests; the feature invalidates it when one comes, goes or is answered. */
export { friendRequestsKey };

/**
 * My friend requests, both ways (E26). Here rather than in the friends feature because the shell needs the count for
 * People in the nav (E59-S03), and importing the feature from the shell would load its buttons with the first visit.
 */
export function useFriendRequests(enabled = true) {
  return useAsServerRendered(useQuery({                    // shared with the shell: hydrates as the server rendered (#834)
    queryKey: friendRequestsKey,
    enabled,
    queryFn: async () => (await api.GET("/api/me/friend-requests")).data as FriendRequests,
  }), friendRequestsKey);
}

/** How many friend requests are waiting for me: the badge on People in the nav (E59-S03). */
export function usePendingFriendRequests(enabled = true): number {
  const { data } = useFriendRequests(enabled);
  return Array.isArray(data?.received) ? data.received.length : 0;
}
