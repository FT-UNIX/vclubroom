import { readPerson, writePerson } from "@/shared/lib/personStorage";

/**
 * What someone was writing in each chat place (a channel, a DM, a Community room), kept for this tab (WA-2, WA-3,
 * #1155): the composer's text and the message being replied to. Switching away and back restores both; sending or
 * cancelling clears them. sessionStorage, so a reload keeps them and another tab doesn't see them. Kept per person and
 * kept through a logout (U-142 A; U-190 may change that for Log out): a draft never comes back for someone else.
 */
const DRAFT = "draft.";
const REPLY = "reply.";

const read = (key: string) => readPerson("session", key);
const write = (key: string, value: string | null) => writePerson("session", key, value || null);

export const readDraft = (place: string | undefined) => (place && read(DRAFT + place)) || "";
export const writeDraft = (place: string | undefined, body: string) => { if (place) write(DRAFT + place, body); };

export function readReply<M>(place: string | undefined): M | null {
  const saved = place ? read(REPLY + place) : null;
  if (!saved) return null;
  try { return JSON.parse(saved) as M; } catch { return null; }
}
export const writeReply = (place: string | undefined, message: unknown) => {
  if (place) write(REPLY + place, message ? JSON.stringify(message) : null);
};
