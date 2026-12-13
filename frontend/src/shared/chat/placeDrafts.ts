/**
 * What someone was writing in each chat place (a channel, a DM, a Community room), kept for this tab (WA-2, WA-3,
 * #1155): the composer's text and the message being replied to. Switching away and back restores both; sending or
 * cancelling clears them. sessionStorage, so a reload keeps them and another tab doesn't see them.
 */
const DRAFT = "clubroom.draft.";
const REPLY = "clubroom.reply.";

function read(key: string): string | null {
  try { return sessionStorage.getItem(key); } catch { return null; }
}
function write(key: string, value: string | null) {
  try {
    if (value) sessionStorage.setItem(key, value); else sessionStorage.removeItem(key);
  } catch { /* storage full or off: the draft lives as long as the page */ }
}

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
