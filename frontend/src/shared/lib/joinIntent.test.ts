import { afterEach, describe, expect, it } from "vitest";
import { rememberJoinIntent, takeJoinIntent } from "./joinIntent";

afterEach(() => sessionStorage.clear());

describe("join intent (#1565)", () => {
  it("counts only for the page our button pointed at, once, and not after half an hour", () => {
    rememberJoinIntent("/c/chess-club", 1_000);
    expect(takeJoinIntent("/c/go-club", 2_000)).toBe(false);                 // another club: and it's used up
    expect(takeJoinIntent("/c/chess-club", 2_000)).toBe(false);
    rememberJoinIntent("/c/chess-club", 1_000);
    expect(takeJoinIntent("/c/chess-club", 2_000)).toBe(true);
    expect(takeJoinIntent("/c/chess-club", 3_000)).toBe(false);              // once
    rememberJoinIntent("/c/chess-club", 0);
    expect(takeJoinIntent("/c/chess-club", 31 * 60 * 1000)).toBe(false);
  });
});
