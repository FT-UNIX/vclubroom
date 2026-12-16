import { describe, expect, it } from "vitest";
import { guardKeys as GUARDS } from "@/features/platform";
import { COMMON_QUESTIONS, linesFor } from "./commonQuestions";

const notifications = COMMON_QUESTIONS.find((q) => q.question === "How do I change which notifications I get?")!;
const QUIET = "To pause phone notifications at night, turn on Quiet hours on the same page.";

describe("Help's guarded lines (HP-2, #1694)", () => {
  it("say Quiet hours only once #1315 has shipped, in its place before Busy", () => {
    expect(linesFor(notifications.answer, [])).not.toContain(QUIET);
    const lines = linesFor(notifications.answer, ["#1315"]);
    expect(lines.indexOf(QUIET)).toBeGreaterThan(0);
    expect(lines.indexOf(QUIET)).toBeLessThan(lines.indexOf("To quiet everything for a while, use Busy instead."));
  });

  it("name only keys What's new knows, so a typo fails here instead of hiding a line", () => {
    const keys = COMMON_QUESTIONS.flatMap((q) => q.answer.flatMap((line) => (typeof line === "string" ? [] : line.needs)));
    expect(keys.filter((key) => !GUARDS.includes(key))).toEqual([]);
  });
});
