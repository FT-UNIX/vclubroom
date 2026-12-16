/**
 * PT-28 (#1233): names sort the way a Portuguese reader expects, accents with their letter ("Ásia" with A, "Élia"
 * with E), case and accents only breaking ties, and numbers in order ("Room 2" before "Room 10").
 */
const collator = new Intl.Collator("pt", { sensitivity: "base", numeric: true });
const tieBreak = new Intl.Collator("pt", { numeric: true });

/** Compares two names for sorting A to Z. */
export function byName(a: string, b: string): number {
  return collator.compare(a, b) || tieBreak.compare(a, b);
}
