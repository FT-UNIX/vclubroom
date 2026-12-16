/**
 * R8C-22 (#1849): the first character as people see it, a grapheme, not one UTF-16 unit: "🎮 Gamers" starts with 🎮,
 * not half of it, and a decomposed "Á" stays whole.
 */
const graphemes = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;

export function firstGrapheme(text: string): string {
  if (!text) return "";
  if (graphemes) return graphemes.segment(text)[Symbol.iterator]().next().value?.segment ?? "";
  return Array.from(text)[0] ?? "";                                       // whole code points, at least
}

/** "Ana Silva" → "AS", "🎮 Gamers" → "🎮G": the first grapheme of the first `count` words, upper-cased. */
export function initialsOf(name: string, count = 2): string {
  return name.split(/\s+/).filter(Boolean).slice(0, count).map((word) => firstGrapheme(word).toUpperCase()).join("");
}
