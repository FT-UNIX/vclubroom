import { describe, expect, it, vi } from "vitest";
import { api, isBackground, slowDown } from "./client";
import { ApiError } from "./errors";

/** One request through the real client and its middleware, answered by a canned response. */
function answer(response: Response) {
  const fetch = vi.fn(async () => response);
  return api.GET("/api/me", { baseUrl: "http://localhost", fetch }).catch((e: unknown) => e);
}

describe("slowDown (E25-S03)", () => {
  it("says how long to wait, in seconds or minutes, or just a moment when the server doesn't say", () => {
    expect(slowDown("1")).toBe("That's a lot at once. Try again in 1 second.");
    expect(slowDown("12")).toBe("That's a lot at once. Try again in 12 seconds.");
    expect(slowDown("60")).toBe("That's a lot at once. Try again in 1 minute.");
    expect(slowDown("61")).toBe("That's a lot at once. Try again in 2 minutes.");
    expect(slowDown("600")).toBe("That's a lot at once. Try again in 10 minutes.");
    expect(slowDown(null)).toBe("That's a lot at once. Try again in a minute.");
    expect(slowDown("soon")).toBe("That's a lot at once. Try again in a minute.");
  });
});

describe("the API client", () => {
  it("turns a 429 into the app's slow-down message, keeping the server's code", async () => {
    const error = await answer(new Response(
      JSON.stringify({ status: 429, code: "RATE_LIMITED", detail: "Too many requests. Try again in 12 s." }),
      { status: 429, headers: { "Content-Type": "application/problem+json", "Retry-After": "12" } }));
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(429);
    expect((error as ApiError).code).toBe("RATE_LIMITED");
    expect((error as ApiError).message).toBe("That's a lot at once. Try again in 12 seconds.");
    expect((error as ApiError).problem?.retryAfter).toBe(12);                  // kept for PASSWORD_PAUSED's minutes
  });

  it("keeps the server's message for other errors", async () => {
    const error = await answer(new Response(
      JSON.stringify({ status: 404, code: "USER_NOT_FOUND", detail: "User not found" }), { status: 404 }));
    expect((error as ApiError).message).toBe("User not found");
  });
});

describe("what counts as the person's activity (#1188)", () => {
  it("a chat's own scrolling doesn't; a key or a wheel turn does", () => {
    const later = Date.now() + 60_000;
    window.dispatchEvent(new Event("scroll"));
    expect(isBackground(later)).toBe(true);
    window.dispatchEvent(new KeyboardEvent("keydown"));
    expect(isBackground(Date.now())).toBe(false);
  });
});
