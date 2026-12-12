/** The friends feature's cache key for my requests (useFriendRequests). No React here: the Next.js app's server code
 * imports it for its prefetch (E43-S06). */
export const friendRequestsKey = ["friends", "requests"] as const;
