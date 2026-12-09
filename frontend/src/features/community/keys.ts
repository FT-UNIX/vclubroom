// Query keys only: no React, so the Next.js app's server code can import them (E43-S06, web/server/people.ts).

export const communityKeys = {
  all: ["community"] as const,
  topics: ["community", "topics"] as const,
  posts: (topic: string, following = false) => ["community", "posts", topic, following] as const,
  thread: (id: string) => ["community", "thread", id] as const,
  adminTopics: ["community", "admin-topics"] as const,
};
