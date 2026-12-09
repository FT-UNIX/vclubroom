// Query keys only: no React, so the Next.js app's server code can import them (E59-S12, web/server/club.ts).

/** Query keys of this feature (08-frontend §5.1). clubId null: the Community's set. */
export const emojiKeys = { set: (clubId: string | null) => ["emoji", clubId ?? "community"] as const };
