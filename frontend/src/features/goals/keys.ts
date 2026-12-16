// Query keys only: no React, so the Next.js app's server code can import them (E43-S05, web/server/club.ts).

export const goalKeys = {
  all: ["goals"] as const,
  club: (clubId: string, archived: boolean) => ["goals", "club", clubId, archived] as const,
  one: (goalId: string) => ["goals", "one", goalId] as const,
  today: ["goals", "today"] as const,                    // Home's Today strip (PF-1 prefetches it)
};
