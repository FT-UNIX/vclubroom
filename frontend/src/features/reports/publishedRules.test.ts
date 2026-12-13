import { describe, expect, it } from "vitest";
import { publishedRules, RULES } from "./RemoveWithReasonDialog";

describe("the rules a removal cites (MO-2, #1185)", () => {
  it("are /rules' own numbered headings, so a chip and the page always agree", () => {
    const body = "# Community rules\n\nIntro.\n\n## 1. Be kind\n\nText.\n\n## 2. No spam\n\n## When something's wrong\n";
    expect(publishedRules(body)).toEqual([{ number: 1, name: "Be kind" }, { number: 2, name: "No spam" }]);
  });

  it("are the approved list until the published rules load", () => {
    expect(publishedRules(undefined)).toHaveLength(RULES.length);
    expect(publishedRules(undefined)[8]).toEqual({ number: 9, name: "No spam, scams or piracy" });
  });
});
