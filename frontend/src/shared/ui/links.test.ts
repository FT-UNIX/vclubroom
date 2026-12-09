import { describe, expect, it } from "vitest";

// E57-S07 (AUDIT P-4): links look like links. Their colour is text-link; text-primary is duck yellow in dark mode, and
// duck yellow is never a link.
const sources = import.meta.glob(["/src/**/*.tsx", "!/src/**/*.test.tsx"],
  { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("links (E57-S07)", () => {
  it("are never primary or duck coloured", () => {
    const wrong: string[] = [];
    const element = /<(Link|NavLink|a)\b[^>]*?className=(?:"([^"]*)"|\{cn\(([^)]*)\))/g;
    for (const [file, source] of Object.entries(sources)) {
      for (let m = element.exec(source); m; m = element.exec(source)) {
        if (/\btext-(primary|duck)\b(?![-/])/.test(m[2] ?? m[3] ?? "")) wrong.push(`${file}: ${m[0].slice(0, 80)}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("underlined ones take the link colour", () => {
    const plain: string[] = [];
    const element = /<(Link|NavLink|a)\b[^>]*?className="([^"]*)"/g;
    for (const [file, source] of Object.entries(sources)) {
      for (let m = element.exec(source); m; m = element.exec(source)) {
        const classes = m[2]!.split(/\s+/);
        if (classes.includes("underline") && !classes.includes("text-link")) plain.push(`${file}: ${m[0].slice(0, 80)}`);
      }
    }
    expect(plain).toEqual([]);
  });
});
