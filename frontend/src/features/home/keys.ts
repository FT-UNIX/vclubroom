// Query keys only: no React, so the Next.js app's server code can import them (web/server/home.ts).

/** My clubs (Home's list): the key the server prefetches too (PF-1, #1733). */
export const MY_CLUBS_KEY = ["me", "memberships"] as const;
