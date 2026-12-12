// Query keys only: no React, so the Next.js app's server code can import them (E43-S05, web/server/club.ts).

/** Query keys of this feature (08-frontend §5.1). */
export const clubKeys = {
  detail: (slugOrId: string) => ["club", slugOrId] as const,
  myRequests: () => ["me", "club-requests"] as const,
  categories: () => ["public", "categories"] as const,
};
