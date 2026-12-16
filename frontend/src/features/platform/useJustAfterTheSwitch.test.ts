import { describe, expect, it } from "vitest";
import type { Me } from "@/features/auth";
import { switchConcerns } from "./useJustAfterTheSwitch";

describe("whom the switch's log in again concerns (FD-1, #1832)", () => {
  it("an account made before the switch, in the 14 days; never one made after", () => {
    const before = { id: "u1", updateCardDue: true } as Me;
    const after = { id: "u2", updateCardDue: false } as Me;
    expect(switchConcerns(before, true)).toBe(true);
    expect(switchConcerns(after, true)).toBe(false);
    expect(switchConcerns(before, false)).toBe(false);                        // after the 14 days
  });

  it("logged out it shows (they're who it's for); while unknown it doesn't", () => {
    expect(switchConcerns(null, true)).toBe(true);
    expect(switchConcerns(undefined, true)).toBe(false);
  });
});
