/** The counts in the names of the nav's badges (PM-1, E59-S10), worded the same in the top bar and the tabs. */
export function unreadConversations(count: number): string {
  return `${count} unread conversation${count === 1 ? "" : "s"}`;
}

export function friendRequests(count: number): string {
  return `${count} friend request${count === 1 ? "" : "s"}`;
}
