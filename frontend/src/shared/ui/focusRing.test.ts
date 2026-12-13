import { describe, expect, it } from "vitest";

// #1354 (WCAG 2.4.7): in Tailwind 4, outline-none and outline-hidden set --tw-outline-style: none, and
// focus-visible:outline-2 draws with that style, so without focus-visible:outline-solid no ring shows at all.
const sources = import.meta.glob(["/src/**/*.{ts,tsx}", "!/src/**/*.test.{ts,tsx}"],
  { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("keyboard focus rings (#1354)", () => {
  it("say outline-solid wherever a focus outline sits on a hidden outline", () => {
    const invisible: string[] = [];
    for (const [file, source] of Object.entries(sources)) {
      source.split("\n").forEach((line, i) => {
        if (/focus-visible:outline-\d/.test(line) && /(?<![\w:-])outline-(none|hidden)(?![\w-])/.test(line)
            && !line.includes("focus-visible:outline-solid")) invisible.push(`${file}:${i + 1}`);
      });
    }
    expect(invisible).toEqual([]);
  });

  it("never use outline-none or a shadow-only focus ring (#1379, FR-1, CT-1)", () => {
    // outline-none hides the ring in forced colours too; a box-shadow ring (focus-visible:ring-3) doesn't show there
    const found: string[] = [];
    for (const [file, source] of Object.entries(sources)) {
      source.split("\n").forEach((line, i) => {
        if (/(?<![\w-])outline-none(?![\w-])/.test(line) || /focus(-visible|-within)?:ring-\d/.test(line)) found.push(`${file}:${i + 1}`);
      });
    }
    expect(found).toEqual([]);
  });
});
