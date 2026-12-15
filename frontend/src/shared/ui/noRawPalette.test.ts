import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * IV19-4 (#1111): colours come from the theme's tokens (theme.css: live, warning, destructive and their -ink for text),
 * which are checked for contrast in both themes; Tailwind's raw palette (text-amber-700, fill-emerald-500) isn't, and
 * failed it (IV19-1..3). This fails on a raw palette class in either app.
 */
const repo = resolve(__dirname, "../../../..");
const ROOTS = ["frontend/src", "web/app"];
const RAW = /\b(?:text|bg|fill|stroke|border|ring|from|to|via|outline|decoration|divide|placeholder|caret|accent|shadow)-(?:red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone)-\d{2,3}\b/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.|\.d\.ts$/.test(entry.name) ? [path] : [];
  });
}

describe("colours come from the theme (IV19-4)", () => {
  it("uses no raw palette classes", () => {
    const found: string[] = [];
    for (const root of ROOTS) {
      let files: string[];
      try { files = sources(join(repo, root)); } catch { continue; }
      for (const file of files) {
        readFileSync(file, "utf8").split("\n").forEach((line, i) => {
          if (RAW.test(line)) found.push(`${relative(repo, file)}:${i + 1}: ${line.trim()}`);
        });
      }
    }
    expect(found).toEqual([]);
  });
});
