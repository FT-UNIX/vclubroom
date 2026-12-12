// Query keys only: no React, so the Next.js app's server code can import them (E43-S05, web/server/club.ts).

export const forumKeys = {
  allPosts: (channelId: string) => ["channel", channelId, "posts"] as const,
  posts: (channelId: string, era: number | null) => ["channel", channelId, "posts", { era }] as const,
  pinned: (channelId: string) => ["channel", channelId, "pinned"] as const,
  allFeeds: ["feed"] as const,
  feed: (clubId: string, era: number | null) => ["feed", clubId, { era }] as const,
  comments: (postId: string) => ["post", postId, "comments"] as const,
  reactionOptions: ["reactions"] as const,
};
