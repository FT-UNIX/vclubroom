import { describe, expect, it } from "vitest";

// TW-1 (#1354): Tailwind 4's preflight draws placeholders at half the text colour (3.37:1 in light mode). A raw
// <input> or <textarea> with a placeholder names its colour; the shared Input and Textarea already do.
const sources = import.meta.glob(["/src/**/*.tsx", "!/src/**/*.test.tsx"],
  { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("placeholders (TW-1, #1354)", () => {
  it("on raw inputs and textareas say placeholder:text-muted-foreground", () => {
    const faint: string[] = [];
    const element = /<(input|textarea)\b[\s\S]*?(\/>|<\/textarea>)/g;               // to its end: "=>" can sit inside
    for (const [file, source] of Object.entries(sources)) {
      for (let m = element.exec(source); m; m = element.exec(source)) {
        if (/\bplaceholder=/.test(m[0]) && !/placeholder:text-/.test(m[0])) faint.push(`${file}: ${m[0].slice(0, 80)}`);
      }
    }
    expect(faint).toEqual([]);
  });
});
