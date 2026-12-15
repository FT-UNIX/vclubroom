import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * TZ-4 (#1089, UXM-180): type is sized in rem, so the browser's text size setting and zoom grow headings and labels
 * with the body text. A pixel text size (text-[13px], also behind a variant like md:) in either app fails here.
 */
const repo = resolve(__dirname, "../../../..");
const ROOTS = ["frontend/src", "web/app"];
const PIXEL_TYPE = /\btext-\[\d+(?:\.\d+)?px\]/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sources(path);
    return /\.(tsx?|css)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [path] : [];
  });
}

describe("type in rem (TZ-4)", () => {
  it("has no pixel text size in either app", () => {
    const found = ROOTS.flatMap((root) => sources(join(repo, root)).flatMap((path) =>
      readFileSync(path, "utf8").split("\n").flatMap((line, i) => (PIXEL_TYPE.test(line) ? [`${relative(repo, path)}:${i + 1}`] : []))));
    expect(found).toEqual([]);
  });
});
