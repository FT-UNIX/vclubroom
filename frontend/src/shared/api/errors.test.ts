import { describe, expect, it } from "vitest";
import { ApiError } from "./errors";

describe("ApiError words (R2C-6, #1079)", () => {
  it("never shows a raw permission or club status", () => {
    expect(new ApiError(403, { status: 403, code: "PERMISSION_DENIED", detail: "Missing club permission MEMBER_REMOVE." }).message)
      .toBe("You can't do this any more: your role changed.");
    expect(new ApiError(409, { status: 409, code: "CLUB_NOT_ACTIVE", detail: "This club is ARCHIVED and is read-only." }).message)
      .toBe("This club is archived, so nothing can change.");
    expect(new ApiError(403, { status: 403, code: "MEMBER_ABOVE_YOU", detail: "You can only act on members whose permissions you also have." }).message)
      .toBe("You can only act on members whose permissions you also have.");     // already in words: kept
  });
});
