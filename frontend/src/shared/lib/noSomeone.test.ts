import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * CH-1 (PD-1, #1639): a person who's missing reads "Deleted account" (personName, plainPersonName), never "Someone".
 * This fails on the string "Someone" on its own, the fallback's shape, in both apps' source. Sentences that start with
 * the word ("Someone mentions me in a club chat", "Someone sends me a friend request" and the other settings labels)
 * aren't that string, and comments don't count.
 */
const repo = resolve(__dirname, "../../../..");
const ROOTS = ["frontend/src", "web/app", "web/server"];
const FALLBACK = /(["'`])Someone\1/;
const COMMENT_ONLY = /^\s*(\/\/|\*|\/\*)/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "e2e" || entry.name === "node_modules" ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.|\.d\.ts$/.test(entry.name) ? [path] : [];
  });
}

describe("a missing person is never Someone (CH-1, PD-1)", () => {
  it("has no \"Someone\" fallback left in either app", () => {
    const found: string[] = [];
    for (const root of ROOTS) {
      let files: string[];
      try { files = sources(join(repo, root)); } catch { continue; }
      for (const file of files) {
        readFileSync(file, "utf8").split("\n").forEach((line, i) => {
          const code = line.replace(/\/\/.*$/, "");                 // a trailing comment isn't code
          if (!COMMENT_ONLY.test(line) && FALLBACK.test(code)) found.push(`${relative(repo, file)}:${i + 1}: ${line.trim()}`);
        });
      }
    }
    expect(found).toEqual([]);
  });
});
