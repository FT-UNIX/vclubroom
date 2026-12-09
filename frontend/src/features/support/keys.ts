// Query keys only: no React, so the Next.js app's server code can import them (E43-S07, web/server/support.ts).

/** Query keys of this feature (08-frontend §5.1): ["support", "tickets"] and ["support", "tickets", number]. */
export const supportKeys = {
  all: ["support"] as const,
  mine: ["support", "tickets"] as const,
  ticket: (number: number) => ["support", "tickets", number] as const,
};
