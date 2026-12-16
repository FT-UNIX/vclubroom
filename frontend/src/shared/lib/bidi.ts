/**
 * PT-8, #1233: names stay whole inside our sentences, whatever their direction. A right-to-left or emoji-only name in
 * "Remove {name} from {club}?" would otherwise drag the words and the question mark around it. Most of our sentences
 * are strings (toasts, page titles, aria-labels), so the isolation is Unicode's FSI … PDI pair, which works in plain
 * text, document.title, push and email alike; <bdi translate="no"> (Bdi) is the markup form of the same thing.
 */
const FSI = "\u2068";
const PDI = "\u2069";

/**
 * Our sentences are left to right, so only two kinds of name can move the words around them: one with right-to-left
 * letters (Hebrew, Arabic and the like), and one with no letters at all (emoji or digits only, which take the
 * direction of their neighbours). Anything else is left as it is: no invisible marks in copied text or in tests.
 */
const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]|[\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;
const LETTER = /\p{L}/u;

/** "Ana Silva" stays; "محمد علي" is wrapped in FSI … PDI. Empty stays empty; an already isolated text isn't wrapped twice. */
export function isolate(text: string): string;
export function isolate(text: string | undefined | null): string | undefined;
export function isolate(text: string | undefined | null): string | undefined {
  if (text === undefined || text === null) return undefined;
  if (!text || (text.startsWith(FSI) && text.endsWith(PDI))) return text;
  if (!RTL.test(text) && LETTER.test(text)) return text;
  return FSI + text + PDI;
}

/** What someone is called in our sentences (PD-1): their name, else "@login", else "Deleted account"; isolated. */
export function personName(person: { displayName?: string | null; login?: string | null } | null | undefined): string {
  if (person?.displayName) return isolate(person.displayName);
  if (person?.login) return isolate(`@${person.login}`);
  return "Deleted account";
}

/**
 * personName's words without the isolation marks (CH-1): for what isolates later (typingText, a sentence's isolate()),
 * splits a name into words, or draws initials from it. Never the word Someone (PD-1).
 */
export function plainPersonName(person: { displayName?: string | null; login?: string | null } | null | undefined): string {
  return person?.displayName || (person?.login ? `@${person.login}` : "Deleted account");
}

/** A club's (or group's, channel's) name in our sentences, isolated. */
export function clubName(club: { name?: string | null } | null | undefined): string {
  return isolate(club?.name ?? "");
}
