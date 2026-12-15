import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * #1384 (design review of the old drafts): one length form for passwords and other minimums, "Use at least 10
 * characters.", as hint and as error alike; never "At least 10 characters.".
 */
const src = resolve(__dirname, "../..");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.|\.d\.ts$/.test(entry.name) ? [path] : [];
  });
}

describe("one length form (#1384)", () => {
  it("says \"Use at least N characters.\", never a bare \"At least N characters.\"", () => {
    const bare = /(?<![Uu]se a)(?:^|[>`"'\s])At least (?:\d+|\{[^}]+\}|\$\{[^}]+\}) characters/m;
    const found = sources(src).filter((path) => bare.test(readFileSync(path, "utf8"))).map((path) => relative(src, path));
    expect(found).toEqual([]);
  });
});
