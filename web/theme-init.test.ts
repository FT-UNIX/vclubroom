import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LARGE_TEXT_PX } from "@/shared/lib/textSize";
import { SHORT_PX, SHORT_QUERY } from "@/shared/lib/visualViewport";

const script = readFileSync(join(__dirname, "public/theme-init.js"), "utf8");

/** Runs theme-init.js against a page with this root font size, screen height and short-query answer. */
function run({ fontPx = 16, height = 844, shortQuery = false }) {
  const attributes = new Set<string>();
  const root = { setAttribute: (name: string) => attributes.add(name), classList: { toggle: () => {} } };
  const page = {
    document: { documentElement: root, cookie: "vclubroom-theme=light" },
    window: { visualViewport: { height }, innerHeight: height },
    getComputedStyle: () => ({ fontSize: `${fontPx}px` }),
    matchMedia: (query: string) => ({ matches: query === SHORT_QUERY ? shortQuery : false }),
    localStorage: { getItem: () => null },
  };
  new Function(...Object.keys(page), script)(...Object.values(page));
  return attributes;
}

describe("theme-init.js before the first paint (NP-1, #1727)", () => {
  it("marks large text and a short screen with the trackers' own rules", () => {
    expect(run({}).size).toBe(0);
    expect(run({ fontPx: LARGE_TEXT_PX })).toContain("data-large-text");
    expect(run({ fontPx: LARGE_TEXT_PX - 1 })).not.toContain("data-large-text");
    expect(run({ height: SHORT_PX - 1 })).toContain("data-short");
    expect(run({ height: SHORT_PX })).not.toContain("data-short");
    expect(run({ shortQuery: true })).toContain("data-short");      // 200% text on a tall phone (P1725-1)
  });

  it("uses the same numbers as the trackers", () => {
    expect(script).toContain(`>= ${LARGE_TEXT_PX})`);
    expect(script).toContain(`height < ${SHORT_PX} `);
    expect(script).toContain(`matchMedia("${SHORT_QUERY}")`);
  });
});
