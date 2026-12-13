/**
 * Storage that belongs to the person logged in (SD-3, SD-4, #1188): drafts, replies, emoji recents, hints. Every key is
 * `clubroom:u:<person id>:<name>`, so one person's leftovers never show for the next on a shared cluster iMac, and
 * logging out wipes them all. Device choices (theme, reduced motion, calendar view) stay under their own keys.
 * Nobody known yet (logged out, or before /api/me answers): nothing is read or kept.
 */
const PREFIX = "clubroom:u:";
/** Keys from before #1188, not tied to a person: wiped with the rest. */
const OLD = ["clubroom.draft.", "clubroom.reply.", "clubroom:recent-emoji:", "people-moved-hint"];

let person: string | null = null;

/** Who is logged in; the shell sets it as soon as /api/me answers. */
export function setPerson(id: string | null | undefined) {
  person = id || null;
}

export function personKey(name: string): string | null {
  return person ? `${PREFIX}${person}:${name}` : null;
}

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

/** Logging out: every person's keys go, in both storages (SD-3). */
export function wipePeople() {
  for (const kind of ["local", "session"] as const) {
    const storage = store(kind);
    if (!storage) continue;
    try {
      const doomed: string[] = [];
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (key && (key.startsWith(PREFIX) || OLD.some((old) => key.startsWith(old)))) doomed.push(key);
      }
      doomed.forEach((key) => storage.removeItem(key));
    } catch { /* storage off */ }
  }
  person = null;
}
