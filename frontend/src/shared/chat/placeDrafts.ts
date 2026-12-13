import { pageLoadedAs, personalKey, signedInAs } from "@/shared/lib/signedInAs";

/**
 * What someone was writing in each chat place (a channel, a DM, a Community room), kept for this tab (WA-2, WA-3,
 * #1155): the composer's text and the message being replied to. Switching away and back restores both; sending or
 * cancelling clears them. sessionStorage, so a reload keeps them and another tab doesn't see them. Keyed by the person
 * too (F408-1): after a logout and someone else's login in this tab, they find an empty composer, not the last one's text.
 */
const DRAFT = "draft.";
const REPLY = "reply.";

/**
 * Before F408-1 drafts were keyed by place alone. Once per page, as soon as it knows who's here, they move to the
 * person the page loaded as, who wrote them (SO-1, #1359: a reload across switch-off day's deploy keeps the session),
 * and go otherwise, since then the tab saw a login or logout and they may be someone else's.
 */
let swept = false;
function sweepUnowned() {
  const person = signedInAs();
  if (swept || person === undefined) return;
  swept = true;
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const old = sessionStorage.key(i);
      const kind = old?.startsWith("clubroom.draft.") ? DRAFT : old?.startsWith("clubroom.reply.") ? REPLY : null;
      if (!old || !kind) continue;
      const value = sessionStorage.getItem(old);
      sessionStorage.removeItem(old);
      const key = personalKey(kind + old.slice("clubroom.".length + kind.length));
      if (person && person === pageLoadedAs() && value && key && !sessionStorage.getItem(key)) sessionStorage.setItem(key, value);
    }
  } catch { /* storage off */ }
}

/** Tests only: a fresh page. */
export function resetDraftsForTests() { swept = false; }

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
