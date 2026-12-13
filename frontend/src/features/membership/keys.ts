// Query keys only: no React, so the Next.js app's server code can import them (E43-S05, web/server/club.ts).

/** Query keys of this feature (08-frontend §5.1): everything about one club lives under ["club", clubId]. */
export const membershipKeys = {
  summary: (clubId: string) => ["club", clubId, "member-summary"] as const,
  me: (clubId: string) => ["club", clubId, "membership", "me"] as const,
  joinRequests: (clubId: string) => ["club", clubId, "join-requests"] as const,
  members: (clubId: string, query: string) => ["club", clubId, "members", { query }] as const,
  roles: (clubId: string) => ["club", clubId, "roles"] as const,
  permissions: ["permissions"] as const,
  clubInvitations: (clubId: string) => ["club", clubId, "ownership-invitations"] as const,
  myInvitations: ["me", "ownership-invitations"] as const,
  myJoinRequests: ["me", "join-requests"] as const,                  // FR-B2 (#1369)
  userSearch: (query: string) => ["users", { query }] as const,
  inviteLinks: (clubId: string) => ["club", clubId, "invite-links"] as const,
  inviteLink: (token: string) => ["invite-link", token] as const,
};
