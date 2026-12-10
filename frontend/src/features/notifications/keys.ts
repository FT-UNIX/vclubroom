// Query keys only: no React, so the Next.js app's server code can import them (web/server/shell.ts, #827).

/** Query keys of this feature (08-frontend §5.1): ["notifications"] and ["notifications", "unread-count"]. */
export const notificationKeys = {
  all: ["notifications"] as const,
  list: (unreadOnly: boolean) => ["notifications", { unreadOnly }] as const,
  unreadCount: ["notifications", "unread-count"] as const,
};
