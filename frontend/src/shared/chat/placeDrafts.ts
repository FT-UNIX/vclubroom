import { personalKey } from "@/shared/lib/signedInAs";

/**
 * What someone was writing in each chat place (a channel, a DM, a Community room), kept for this tab (WA-2, WA-3,
 * #1155): the composer's text and the message being replied to. Switching away and back restores both; sending or
 * cancelling clears them. sessionStorage, so a reload keeps them and another tab doesn't see them. Keyed by the person
 * too (F408-1): after a logout and someone else's login in this tab, they find an empty composer, not the last one's text.
 */
const DRAFT = "draft.";
const REPLY = "reply.";

/** Before F408-1 drafts were keyed by place alone: nobody's now, so they go. */
let swept = false;
function sweepUnowned() {
  if (swept) return;
  swept = true;
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (key?.startsWith("clubroom.draft.") || key?.startsWith("clubroom.reply.")) sessionStorage.removeItem(key);
    }
  } catch { /* storage off */ }
}

function read(name: string): string | null {
  sweepUnowned();
  const key = personalKey(name);
  if (!key) return null;
  try { return sessionStorage.getItem(key); } catch { return null; }
}
function write(name: string, value: string | null) {
  sweepUnowned();
  const key = personalKey(name);
  if (!key) return;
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

/**
 * #1365: a place's unsent messages, kept per person like its draft (the same clubroom:u:{id}: keys), so a reload (the
 * "Clubroom was updated" bar, a crash) finds them again. The outbox names its owner itself, since it restores a place
 * once per page. JSON of the outbox's rows; an empty list removes the key.
 */
const outboxKey = (person: string, place: string) => `clubroom:u:${person}:outbox.${place}`;
export function readOutbox<T>(person: string | undefined, place: string | undefined): T[] {
  if (!person || !place) return [];
  try {
    const list = JSON.parse(sessionStorage.getItem(outboxKey(person, place)) ?? "[]") as unknown;
    return Array.isArray(list) ? list as T[] : [];
  } catch { return []; }
}
export const writeOutbox = (person: string | undefined, place: string | undefined, list: readonly unknown[]) => {
  if (!person || !place) return;
  try {
    if (list.length) sessionStorage.setItem(outboxKey(person, place), JSON.stringify(list));
    else sessionStorage.removeItem(outboxKey(person, place));
  } catch { /* storage full or off: they last as long as the page */ }
};
