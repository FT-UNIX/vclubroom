import { personalKey, setSignedInAs } from "./signedInAs";
/**
 * Storage that belongs to the person logged in (SD-3, SD-4, #1188): drafts, replies, emoji recents, hints. Every key is
 * `clubroom:u:<person id>:<name>`, so one person's leftovers never show for the next on a shared cluster iMac, and
 * logging out wipes them, drafts aside (U-142 A, LOG_OUT_CLEARS_DRAFTS). Device choices (theme, reduced motion, calendar view) stay under their own keys.
 * Nobody known yet (logged out, or before /api/me answers): nothing is read or kept.
 */
const PREFIX = "clubroom:u:";
/** Keys from before #1188, not tied to a person: wiped with the rest. */
const OLD = ["clubroom.draft.", "clubroom.reply.", "clubroom:recent-emoji:", "people-moved-hint", "clubroom.quietNudge."];

/**
 * Who is logged in comes from signedInAs (F408-1), which followSessionAcrossTabs keeps to ["me"]: one person for drafts,
 * recents and hints alike, under the same clubroom:u:<id>: keys.
 */
export { setSignedInAs as setPerson } from "./signedInAs";
export const personKey = (name: string): string | null => personalKey(name);

type Kind = "local" | "session";
const store = (kind: Kind): Storage | null => {
  try { return kind === "local" ? localStorage : sessionStorage; } catch { return null; }
};

export function readPerson(kind: Kind, name: string): string | null {
  const key = personKey(name);
  if (!key) return null;
  try { return store(kind)?.getItem(key) ?? null; } catch { return null; }
}

export function writePerson(kind: Kind, name: string, value: string | null) {
  const key = personKey(name);
  if (!key) return;
  try {
    if (value === null) store(kind)?.removeItem(key); else store(kind)?.setItem(key, value);
  } catch { /* storage full or off: kept for this page only */ }
}

/**
 * Whether my own Log out also clears what I was writing on this browser: open question U-190. Until it's answered,
 * drafts stay (U-142 A); a session that ends any other way (idle, password change, logged out elsewhere) never
 * clears them.
 */
export const LOG_OUT_CLEARS_DRAFTS = false;

/** A chat place's draft or reply (placeDrafts): kept unless `drafts` says otherwise. */
const isDraft = (key: string) => /^clubroom:u:[^:]+:(draft|reply|outbox)\./.test(key);   // #1365: unsent messages too

/** Logging out: every person's keys go, in both storages (SD-3), drafts only when asked. */
export function wipePeople({ drafts = false }: { drafts?: boolean } = {}) {
  for (const kind of ["local", "session"] as const) {
    const storage = store(kind);
    if (!storage) continue;
    try {
      const doomed: string[] = [];
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (key && (key.startsWith(PREFIX) || OLD.some((old) => key.startsWith(old))) && (drafts || !isDraft(key))) doomed.push(key);
      }
      doomed.forEach((key) => storage.removeItem(key));
    } catch { /* storage off */ }
  }
  setSignedInAs(null);                                         // and nobody is logged in any more
}
