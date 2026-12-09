// Query keys only: no React, so the Next.js app's server code can import them (E43-S05, web/server/club.ts).

/** Query keys of this feature (08-frontend §5.1). Spaces sit under ["club", clubId], so joining refreshes them. */
export const spaceKeys = {
  ofClub: (clubId: string) => ["club", clubId, "spaces"] as const,
  managed: (clubId: string) => ["club", clubId, "spaces", { includeArchived: true }] as const,
  channel: (channelId: string) => ["channel", channelId] as const,
  busy: (clubId: string) => ["club", clubId, "busy"] as const,
};
