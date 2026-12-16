import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { navLinkClass } from "@/app/layouts/navLinkClass";
import { CURRENT_ROW, CURRENT_TAB, CURRENT_TAB_TOP } from "./currentMark";

/** The muted fill as a class of its own (hover:bg-muted and the like are fine: that's hover). */
const fill = /(^|\s)(lg:)?bg-muted(\s|$)/;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\./.test(name) ? [path] : [];
  });
}

describe("the current row or nav link (UXW-41)", () => {
  it("is a 3 px primary bar, at the start edge for rows and under the label for tabs", () => {
    expect(CURRENT_ROW).toContain("before:start-0");
    expect(CURRENT_ROW).toContain("before:w-[3px]");
    expect(CURRENT_TAB).toContain("after:h-[3px]");
    expect(CURRENT_TAB_TOP).toContain("before:top-0");
    for (const mark of [CURRENT_ROW, CURRENT_TAB, CURRENT_TAB_TOP]) expect(mark).toContain("bg-primary");
  });

  it("marks the top nav's current link with the bar, never the hover fill", () => {
    const current = navLinkClass({ isActive: true });
    expect(current).toContain("after:bg-primary");
    expect(current).not.toMatch(fill);
    expect(navLinkClass({ isActive: false })).not.toContain("after:bg-primary");
  });

  it("keeps every current-item bar in forced colours, where a primary bar would go white on white (MK-1, VS-12)", () => {
    const root = join(__dirname, "../..");
    const offenders = sources(root).flatMap((file) => readFileSync(file, "utf8").split("\n")
      .filter((line) => /\b(after|before):bg-primary\b/.test(line) && !/forced-colors:(after|before):bg-\[CanvasText\]/.test(line))
      .map((line) => `${file.slice(root.length + 1)}: ${line.trim().slice(0, 120)}`));
    expect(offenders).toEqual([]);
  });

  it("leaves no current or selected state marked by the fill alone", () => {
    const root = join(__dirname, "../..");
    const offenders = sources(root).flatMap((file) => readFileSync(file, "utf8").split("\n")
      .filter((line) => /\b(selected|isActive|active|current)\b[^\n]{0,40}(\?|&&) *"(?:[^"]*\s)?(lg:)?bg-muted[\s"]/.test(line))
      .map((line) => `${file.slice(root.length + 1)}: ${line.trim().slice(0, 120)}`));
    expect(offenders).toEqual([]);
  });
});
