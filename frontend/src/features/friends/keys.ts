// Query keys only: no React, so the Next.js app's server code can import them (E43-S06, web/server/people.ts).
import { friendRequestsKey } from "@/shared/api/friendRequestsKey";

export const friendKeys = {
  all: ["friends"] as const,
  list: ["friends", "list"] as const,
  requests: friendRequestsKey,
  with: (userId: string) => ["friends", "with", userId] as const,
};
