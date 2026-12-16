import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, ConfirmCancelled, failureLine, failureText, notTakingMembers, OFFLINE_TEXT, passwordPausedMinutes } from "./errors";

const api = (status: number, extra: object = {}) => new ApiError(status, { status, ...extra });

afterEach(() => vi.unstubAllGlobals());

describe("failureText (failure-copy.md FC2-1)", () => {
  it("says offline for a request that never got through", () => {
    expect(failureText(new TypeError("Failed to fetch"), { action: "send" })).toEqual({ text: OFFLINE_TEXT, retry: true, refresh: false });
    expect(failureText(Object.assign(new Error("x"), { name: "TimeoutError" }), { action: "send" }).text).toBe(OFFLINE_TEXT);
    vi.stubGlobal("navigator", { onLine: false });
    expect(failureText(api(500), { action: "send" }).text).toBe(OFFLINE_TEXT);
  });

  it("says Clubroom is updating for nginx's 503 mid-deploy, with Try again (WG-3, #1748)", () => {
    expect(failureText(api(503, { code: "SERVICE_UNAVAILABLE", detail: "Clubroom is updating. Try again in a minute." }), { action: "log in" }))
      .toEqual({ text: "Clubroom is updating. Try again in a minute.", retry: true, refresh: false });
  });

  it("says a club's state in the app's words, never the raw status, and the reason's limit as the server names it (#1769)", () => {
    const notActive = (detail: string) => failureText(api(422, { code: "CLUB_NOT_ACTIVE", detail }), { action: "save" });
    expect(notActive("This club is ARCHIVED and is read-only.")).toMatchObject({ text: "This club is archived.", refresh: true });
    // #1796: a pending club's own details, with its name, show as sent
    expect(notActive("You can change Robot Lab's address once it's approved.").text).toBe("You can change Robot Lab's address once it's approved.");
    expect(notActive("You can change how people join once Robot Lab is approved.").text).toBe("You can change how people join once Robot Lab is approved.");
    expect(failureText(api(403, { code: "NOT_CLUB_FOUNDER", detail: "Only the person who asked for this club can edit it until it's approved." }), { action: "save" }).text)
      .toBe("Only the person who asked for this club can edit it until it's approved.");
    expect(notActive("This club is PENDING and is read-only.")).toMatchObject({ text: "This club is read-only for now.", refresh: true });
    expect(notTakingMembers(api(422, { code: "CLUB_NOT_ACTIVE", detail: "This club is archived." }))).toBe("This club is archived, so it isn't taking members.");
    expect(notTakingMembers(api(422, { code: "CLUB_NOT_ACTIVE", detail: "This club is PENDING and is read-only." }))).toBe("This club isn't taking members right now.");
    expect(failureText(api(400, { code: "REASON_TOO_LONG", detail: "Use 200 characters or fewer for the reason." }), { action: "remove them" }).text)
      .toBe("Use 200 characters or fewer for the reason.");
    expect(failureText(api(422, { code: "INVITE_LINK_LIMIT_REACHED", detail: "This club already has 20 working invite links. Revoke one first." }), { action: "make the link" }).text)
      .toBe("This club has 20 working links. Turn one off to make another.");
  });

  it("says a two-factor lock's wait, and the identity codes as the server words them (#1771)", () => {
    expect(failureText(api(422, { code: "TWO_FACTOR_LOCKED", detail: "Too many wrong codes. Try again in 15 minutes." }), { action: "check the code" }).text)
      .toBe("Too many wrong codes. Wait 15 minutes and try again.");
    expect(failureText(api(429, { code: "TWO_FACTOR_LOCKED", retryAfter: 60 }), { action: "check the code" }).text).toBe("Too many wrong codes. Wait 1 minute and try again.");
    expect(failureText(api(422, { code: "TWO_FACTOR_LOCKED" }), { action: "check the code" }).text).toBe("Too many wrong codes. Wait a few minutes and try again.");
    for (const [code, detail] of [["SESSION_NOT_FOUND", "That session already ended."], ["ACCOUNT_DISABLED", "This account is disabled. If you think that's a mistake, tell us."],
["TWO_FACTOR_CODE_WRONG", "That code isn't right. 4 tries left."]]) {
      expect(failureText(api(400, { code, detail }), { action: "save" }).text).toBe(detail);
    }
    expect(failureText(api(400, { code: "PASSWORD_TOO_LONG", detail: "Passwords can be at most 72 bytes." }), { action: "save" }).text)
      .toBe("Use a shorter password: at most 72 letters, fewer with accents or emoji.");
  });

  it("says nothing for a 401: the session dialog takes over", () => {
    expect(failureText(api(401), { action: "save" }).text).toBe("");
  });

  it("puts the screen's own words first, then approved server copy, never unapproved server text", () => {
    const full = api(422, { code: "GROUP_FULL", detail: "group.size > 50" });
    expect(failureText(full, { action: "add", known: { GROUP_FULL: "A group has at most 50 people." } }).text).toBe("A group has at most 50 people.");
    expect(failureText(api(409, { code: "HANDLE_TAKEN", detail: "That name is taken." }), { action: "save" }).text).toBe("That name is taken. Try another.");
    expect(failureText(api(422, { code: "CLUB_NOT_ARCHIVED", detail: "Only archived clubs can be revived." }), { action: "revive" }))
      .toMatchObject({ text: "This club isn't archived any more.", refresh: true });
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

  it("words the limits with the number the server names, and points to Requests (limits pass)", () => {
    const limited = (code: string, detail: string) => failureText(api(409, { code, detail }), { action: "send" });
    expect(limited("TOO_MANY_PENDING_REQUESTS", "You already have 3 club requests waiting for review.").text)
      .toBe("You already have 3 clubs waiting for approval. You can ask for another once one is decided.");
    const friends = limited("TOO_MANY_FRIEND_REQUESTS", "You have 50 friend requests waiting. Cancel some before sending more.");
    expect(friends.text).toBe("You have 50 friend requests waiting for an answer. Cancel some in People › Requests to send more.");
    expect(friends.link).toEqual({ label: "Requests", to: "/people/requests" });
    expect(limited("TOO_MANY_ATTACHMENTS", "Up to 10 attachments per message.").text).toBe("You can attach up to 10 files to one message.");
    expect(limited("PROFILE_TOO_MANY_LINKS", "Up to 5 links.").text).toBe("You can add up to 5 links.");
    expect(limited("COMMUNITY_TOO_MANY_IMAGES", "A post can have up to 4 images.").text).toBe("A post can have up to 4 pictures.");
    expect(limited("COMMUNITY_TOO_MANY_IMAGES", "").text).not.toMatch(/images/);
    // #1468/#1512: too many pixels names the limit when the server does, and never says "Try again"
    expect(limited("MEDIA_TOO_MANY_PIXELS", "Pictures can be up to 40 megapixels.").text).toBe("This picture is too big to use. Choose one under 40 megapixels.");
    expect(limited("MEDIA_TOO_MANY_PIXELS", "").text).toBe("This picture is too big to use. Choose a smaller one.");
    expect(limited("MEDIA_TOO_MANY_PIXELS", "").retry).toBe(false);
  });

  it("says how long to wait from Retry-After, in seconds or whole minutes from 60 up (RATE_LIMITED)", () => {
    const wait = (retryAfter?: number) => failureText(api(429, { code: "RATE_LIMITED", retryAfter }), { action: "send" }).text;
    expect(wait(1)).toBe("That's a lot at once. Try again in 1 second.");
    expect(wait(30)).toBe("That's a lot at once. Try again in 30 seconds.");
    expect(wait(60)).toBe("That's a lot at once. Try again in 1 minute.");
    expect(wait(125)).toBe("That's a lot at once. Try again in 3 minutes.");
    expect(wait()).toBe("That's a lot at once. Try again in a minute.");
    // DZ-6 (#1136): the proxy's login limit has its own words, whatever the wait
    expect(failureText(api(429, { code: "LOGIN_RATE_LIMITED", retryAfter: 60 }), { action: "send" }).text).toBe("Too many tries. Wait a minute and try again.");
    // the developer API's own limits keep the server's words
    expect(failureText(api(429, { code: "RATE_LIMIT_PUBLIC_BURST", detail: "Slow down: 10 a second." }), { action: "send" }).text).toBe("Slow down: 10 a second.");
  });
});

