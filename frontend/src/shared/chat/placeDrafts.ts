/**
 * What someone was writing in each chat place (a channel, a DM, a Community room), kept for this tab (WA-2, WA-3,
 * #1155): the composer's text and the message being replied to. Switching away and back restores both; sending or
 * cancelling clears them. sessionStorage, so a reload keeps them and another tab doesn't see them.
 *
 * SO-1 (#1359, SD-4): keyed by person, `clubroom:u:{personId}:draft.{place}` and `…:reply.{place}`, so whoever logs in
 * next in this tab (a shared computer, or switch-off day's new login) never sees someone else's half-written message.
 * Logging out keeps them (U-190 B): the same person logging back in finds them again. Nothing is kept for nobody:
 * without a person, drafts live as long as the page.
 */
const OLD_DRAFT = "clubroom.draft.";
const OLD_REPLY = "clubroom.reply.";
const key = (person: string, kind: "draft" | "reply" | "outbox", place: string) => `clubroom:u:${person}:${kind}.${place}`;

function storage(): Storage | null {
  try { return typeof sessionStorage === "undefined" ? null : sessionStorage; } catch { return null; }
}
function read(k: string): string | null {
  try { return storage()?.getItem(k) ?? null; } catch { return null; }
}
function write(k: string, value: string | null) {
  try {
    if (value) storage()?.setItem(k, value); else storage()?.removeItem(k);
  } catch { /* storage full or off: the draft lives as long as the page */ }
}
function keys(): string[] {
  const s = storage();
  if (!s) return [];
  return Array.from({ length: s.length }, (_, i) => s.key(i)).filter((k): k is string => k !== null);
}

/**
 * Who was logged in when this page loaded: the first answer of /api/me (useMe notes it). undefined until then, null
 * for nobody.
 */
let loadedAs: string | null | undefined;
let migrated = false;
export function noteSessionPerson(person: string | null) {
  if (loadedAs === undefined) loadedAs = person;
}

/**
 * The keys before SO-1 had no person. Once per page they go: to the person the page loaded as, who wrote them
 * (a reload across the deploy keeps the session), and dropped otherwise, since then the tab saw a login or logout and
 * they may be someone else's.
 */
function migrate(person: string) {
  if (migrated) return;
  migrated = true;
  for (const k of keys()) {
    const kind = k.startsWith(OLD_DRAFT) ? "draft" : k.startsWith(OLD_REPLY) ? "reply" : null;
    if (!kind) continue;
    const value = read(k);
    write(k, null);
    const place = k.slice((kind === "draft" ? OLD_DRAFT : OLD_REPLY).length);
    if (loadedAs === person && value && !read(key(person, kind, place))) write(key(person, kind, place), value);
  }
}

export function readDraft(person: string | undefined, place: string | undefined) {
  if (!person || !place) return "";
  migrate(person);
  return read(key(person, "draft", place)) || "";
}
export const writeDraft = (person: string | undefined, place: string | undefined, body: string) => {
  if (person && place) write(key(person, "draft", place), body);
};

export function readReply<M>(person: string | undefined, place: string | undefined): M | null {
  if (!person || !place) return null;
  migrate(person);
  const saved = read(key(person, "reply", place));
  if (!saved) return null;
  try { return JSON.parse(saved) as M; } catch { return null; }
}
export const writeReply = (person: string | undefined, place: string | undefined, message: unknown) => {
  if (person && place) write(key(person, "reply", place), message ? JSON.stringify(message) : null);
};

/**
 * #1365: a place's unsent messages, kept per person like its draft, so a reload (the "Clubroom was updated" bar, a
 * crash) finds them again. JSON of the outbox's rows; an empty list removes the key.
 */
export function readOutbox<T>(person: string | undefined, place: string | undefined): T[] {
  if (!person || !place) return [];
  const saved = read(key(person, "outbox", place));
  if (!saved) return [];
  try { const list = JSON.parse(saved) as unknown; return Array.isArray(list) ? list as T[] : []; } catch { return []; }
}
export const writeOutbox = (person: string | undefined, place: string | undefined, list: readonly unknown[]) => {
  if (person && place) write(key(person, "outbox", place), list.length ? JSON.stringify(list) : null);
};

/** Tests only: forget what this page load noted. */
export function resetDraftsForTests() {
  loadedAs = undefined;
  migrated = false;
}
