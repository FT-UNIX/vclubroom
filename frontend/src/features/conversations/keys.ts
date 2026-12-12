// Query keys only: no React, so the Next.js app's server code can import them (E43-S06, web/server/people.ts).

export const conversationKeys = {
  all: ["conversations"] as const,
  list: ["conversations", "list"] as const,
  one: (id: string) => ["conversations", "one", id] as const,
  messages: (id: string) => ["conversations", "messages", id] as const,
  canMessage: (userId: string) => ["conversations", "can-message", userId] as const,
  settings: ["conversations", "settings"] as const,
};
