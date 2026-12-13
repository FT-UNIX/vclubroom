import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, ConfirmCancelled, failureLine, failureText, OFFLINE_TEXT, passwordPausedMinutes } from "./errors";

const api = (status: number, extra: object = {}) => new ApiError(status, { status, ...extra });

afterEach(() => vi.unstubAllGlobals());

describe("failureText (failure-copy.md FC2-1)", () => {
  it("says offline for a request that never got through", () => {
    expect(failureText(new TypeError("Failed to fetch"), { action: "send" })).toEqual({ text: OFFLINE_TEXT, retry: true, refresh: false });
    expect(failureText(Object.assign(new Error("x"), { name: "TimeoutError" }), { action: "send" }).text).toBe(OFFLINE_TEXT);
    vi.stubGlobal("navigator", { onLine: false });
    expect(failureText(api(500), { action: "send" }).text).toBe(OFFLINE_TEXT);
  });

  it("says nothing for a 401: the session dialog takes over", () => {
    expect(failureText(api(401), { action: "save" }).text).toBe("");
  });

  it("puts the screen's own words first, then approved server copy, never unapproved server text", () => {
    const full = api(422, { code: "GROUP_FULL", detail: "group.size > 50" });
    expect(failureText(full, { action: "add", known: { GROUP_FULL: "A group has at most 50 people." } }).text).toBe("A group has at most 50 people.");
    expect(failureText(api(409, { code: "HANDLE_TAKEN", detail: "That name is taken." }), { action: "save" }).text).toBe("That name is taken. Try another.");
    expect(failureText(api(422, { code: "CLUB_NOT_ARCHIVED", detail: "Only archived clubs can be revived." }), { action: "revive" }).text)
      .toBe("Only archived clubs can be revived.");
    expect(failureText(full, { action: "add them" }).text).toBe("Couldn't add them. Check the form and try again.");
  });

  it("falls back by status", () => {
    expect(failureText(api(403, { detail: "Missing club permission X." }), { action: "save" })).toMatchObject({ text: "You can't do this any more.", refresh: true });
    expect(failureText(api(404), { action: "save" })).toMatchObject({ text: "This was deleted or archived.", refresh: true });
    expect(failureText(api(409), { action: "save" })).toMatchObject({ text: "Someone changed this. Here's the latest.", refresh: true });
    expect(failureText(api(503, { errorId: "abc123" }), { action: "save" }))
      .toEqual({ text: "Something went wrong on our side. Try again.", retry: true, refresh: false, errorId: "abc123" });
    expect(failureText(api(500), { action: "save" }).errorId).toBeUndefined();     // never "Error ID undefined"
    expect(failureText(new Error("boom"), { action: "change your status" }).text).toBe("Couldn't change your status. Try again.");
  });

  it("leaves a 400's field errors to the form", () => {
    const failure = failureText(api(400, { errors: [{ field: "name", message: "Fill this in." }] }), { action: "save" });
    expect(failure.text).toBe("");
    expect(failure.fields).toEqual([{ field: "name", message: "Fill this in." }]);
  });

  it("gives inline lines the same words, and nothing for a cancelled confirmation (FC2-7)", () => {
    expect(failureLine(new Error("x"), "make a new link")).toBe("Couldn't make a new link. Try again.");
    expect(failureLine(new ConfirmCancelled(), "create the token")).toBe("");
  });

  it("says how long a paused password waits, in whole minutes rounded up (PASSWORD_PAUSED)", () => {
    const paused = (retryAfter: number) => api(429, { code: "PASSWORD_PAUSED", retryAfter });
    expect(passwordPausedMinutes(paused(61))).toBe(2);
    expect(passwordPausedMinutes(paused(30))).toBe(1);
    expect(failureText(paused(30), { action: "confirm it's you" }).text).toBe("Too many tries. Wait 1 minute and try again, or reset your password.");
    expect(failureText(paused(900), { action: "save" }).text).toBe("Too many tries. Wait 15 minutes and try again, or reset your password.");
    expect(passwordPausedMinutes(api(429))).toBeNull();
  });
});
