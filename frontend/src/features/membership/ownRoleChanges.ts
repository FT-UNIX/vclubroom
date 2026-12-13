/**
 * F424-1: when this tab saved roles, the membership push that follows is my own change, already said by the editor's
 * "Roles saved.", so it gets no "Your role in … changed." The push carries no actor, so it's the next 5 s per club.
 */
export const OWN_CHANGE_MS = 5_000;
const savedAt = new Map<string, number>();

export function noteOwnRolesChange(clubId: string, now = Date.now()) {
  savedAt.set(clubId, now);
}

export function isOwnRolesChange(clubId: string, now = Date.now()): boolean {
  const at = savedAt.get(clubId);
  return at !== undefined && now - at < OWN_CHANGE_MS;
}
