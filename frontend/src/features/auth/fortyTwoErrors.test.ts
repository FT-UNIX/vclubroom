import { describe, expect, it } from "vitest";
import { fortyTwoLinkFailure } from "./fortyTwoErrors";

describe("fortyTwoLinkFailure (LF-1, #1363)", () => {
  it("says the neutral line without a reason, never that it's linked elsewhere", () => {
    expect(fortyTwoLinkFailure(null)).toBe("Linking 42 didn't work. Try again, or tell us if it keeps happening.");
    expect(fortyTwoLinkFailure("")).toBe("Linking 42 didn't work. Try again, or tell us if it keeps happening.");
    expect(fortyTwoLinkFailure("something_new")).toBe("Linking 42 didn't work. Try again, or tell us if it keeps happening.");
  });

  it("says what happened for each reason", () => {
    expect(fortyTwoLinkFailure("link_expired")).toBe("That took too long, so 42 isn't linked. Try again.");
    expect(fortyTwoLinkFailure("cancelled")).toBe("You cancelled at 42. Nothing changed.");
    expect(fortyTwoLinkFailure("unavailable")).toBe("42 isn't answering. Try again in a few minutes.");
    expect(fortyTwoLinkFailure("linked_elsewhere")).toBe("Your 42 login is already linked to another Clubroom account. Tell us and an admin will sort it out.");
  });
});
