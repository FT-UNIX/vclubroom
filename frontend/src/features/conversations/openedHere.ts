/**
 * FV-3 (#1741): whether the person opened a conversation themselves, from here (a row, New message, Message on a
 * profile, joining a group): then it opens on its composer. A cold load or a reload arrives like any page, so the skip
 * links come first. A module's memory: a reload forgets it, as it should.
 */
let opened: string | null = null;

export function markOpened(conversationId: string | undefined) { opened = conversationId ?? null; }
export function wasOpened(conversationId: string): boolean { return opened === conversationId; }
export function forgetOpened(conversationId: string) { if (opened === conversationId) opened = null; }
