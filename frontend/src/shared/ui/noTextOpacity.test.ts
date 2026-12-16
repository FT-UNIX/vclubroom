import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * S-5 (#1111): text is never dimmed with opacity, which drops it under the contrast it needs in both themes; muted text
 * uses text-muted-foreground. This fails on a partial opacity (opacity-10 … opacity-95) on an element that holds text.
 * opacity-0 / opacity-100 (show and hide) are fine, and a line saying `opacity-ok: <why>` (a picture, not text) is
 * allowed.
 */
const repo = resolve(__dirname, "../../../..");
const ROOTS = ["frontend/src", "web/app"];
const DIMMED_TEXT = /<(label|p|span|li|h[1-6]|a|td|th|dt|dd|strong|em)\b[^>]*\bopacity-[1-9]\d\b/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sources(path);
    return /\.tsx$/.test(entry.name) && !/\.test\./.test(entry.name) ? [path] : [];
  });
}

describe("no opacity on text (S-5)", () => {
  it("dims text with colour, never opacity", () => {
    const found: string[] = [];
    for (const root of ROOTS) {
      let files: string[];
      try { files = sources(join(repo, root)); } catch { continue; }
      for (const file of files) {
        readFileSync(file, "utf8").split("\n").forEach((line, i) => {
          if (DIMMED_TEXT.test(line) && !/opacity-ok: \S/.test(line)) found.push(`${relative(repo, file)}:${i + 1}: ${line.trim()}`);
        });
      }
    }
    expect(found).toEqual([]);
  });
});
