import { afterEach, describe, expect, it } from "vitest";
import { peekReturnTo, rememberReturnTo, takeReturnTo } from "./returnTo";

afterEach(() => sessionStorage.clear());

describe("the page someone came for (FD-2, #1195)", () => {
  it("survives a failed attempt, for 30 minutes, then goes", () => {
    const at = Date.parse("2026-12-13T10:00:00Z");
    rememberReturnTo("/invite/abc", at);
    expect(peekReturnTo(at + 60_000)).toBe("/invite/abc");             // back on Log in after a failure: still there
    expect(peekReturnTo(at + 29 * 60_000)).toBe("/invite/abc");
    expect(takeReturnTo(at + 31 * 60_000)).toBeNull();
    expect(peekReturnTo(at)).toBeNull();                                // taken
  });
});
