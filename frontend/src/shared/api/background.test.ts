import { describe, expect, it } from "vitest";
import { isBackground } from "./client";

describe("background requests (#1188)", () => {
  it("counts a request as the person's within 5 s of their input, and as the app's after", () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    const now = Date.now();
    expect(isBackground(now + 1_000)).toBe(false);
    expect(isBackground(now + 6_000)).toBe(true);
  });
});
