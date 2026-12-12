/**
 * A club's colour (PT-15, E43-S15): a stable hue from its id, one of 8, each at least 3:1 against the card in its theme.
 * The club's name is always printed beside it, so colour is never the only cue (PT-5). One place, so a colour the club
 * chooses can take over here later.
 */
const HUES = {
  dark: ["#6ea8ff", "#3ddc97", "#ffb547", "#ff7aa8", "#b18cff", "#4fd6e0", "#ff8f5a", "#c6d84f"],
  light: ["#2f6fe0", "#107a54", "#a8650a", "#c2336b", "#7048d6", "#0e7f8a", "#c2541f", "#6b7a12"],
} as const;

export function clubHue(clubId: string, theme: "light" | "dark"): string {
  let hash = 0;
  for (const char of clubId) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return HUES[theme][Math.abs(hash) % HUES[theme].length]!;
}

/**
 * Both themes' hues as CSS variables, for an element styled with `bg-(--club-hue-light) dark:bg-(--club-hue-dark)`:
 * the right one shows without knowing the theme while rendering (on the server too).
 */
export function clubHueStyle(clubId: string): Record<"--club-hue-light" | "--club-hue-dark", string> {
  return { "--club-hue-light": clubHue(clubId, "light"), "--club-hue-dark": clubHue(clubId, "dark") };
}
