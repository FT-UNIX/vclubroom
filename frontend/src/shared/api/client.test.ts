import { describe, expect, it, vi } from "vitest";
import { api, slowDown } from "./client";
import { ApiError, NetworkError, OFFLINE_WORDS, SERVER_WORDS } from "./errors";

/** One request through the real client and its middleware, answered by a canned response. */
function answer(response: Response) {
  const fetch = vi.fn(async () => response);
  return api.GET("/api/me", { baseUrl: "http://localhost", fetch }).catch((e: unknown) => e);
}

describe("slowDown (E25-S03)", () => {
  it("says how long to wait, in seconds or minutes, or just a moment when the server doesn't say", () => {
    expect(slowDown("1")).toBe("You're going a bit fast. Try again in 1 second.");
    expect(slowDown("12")).toBe("You're going a bit fast. Try again in 12 seconds.");
    expect(slowDown("600")).toBe("You're going a bit fast. Try again in 10 minutes.");
    expect(slowDown(null)).toBe("You're going a bit fast. Wait a moment, then try again.");
    expect(slowDown("soon")).toBe("You're going a bit fast. Wait a moment, then try again.");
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
    expect((error as ApiError).message).toBe("You're going a bit fast. Try again in 12 seconds.");
  });

  it("keeps the server's message for other errors", async () => {
    const error = await answer(new Response(
      JSON.stringify({ status: 404, code: "USER_NOT_FOUND", detail: "User not found" }), { status: 404 }));
    expect((error as ApiError).message).toBe("User not found");
  });

  it("words a request that never arrived and a server failure, never \"Failed to fetch\" or \"HTTP 500\" (#1060, #1020)", async () => {
    // the app's own fetch path (the client's send), not a per-call fetch, which would bypass it
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    const offline = await api.GET("/api/me", { baseUrl: "http://localhost" }).catch((e: unknown) => e);
    vi.unstubAllGlobals();
    expect(offline).toBeInstanceOf(NetworkError);
    expect((offline as Error).message).toBe(OFFLINE_WORDS);

    const down = await answer(new Response("<html>Bad gateway</html>", { status: 502 }));
    expect((down as ApiError).message).toBe(SERVER_WORDS);
    const bare = await answer(new Response("", { status: 404 }));
    expect((bare as ApiError).message).toBe("It isn't there any more.");
  });

  it("lets a cancelled request stay cancelled", async () => {
    const aborted = await api.GET("/api/me", { baseUrl: "http://localhost",
      fetch: vi.fn(async () => { throw new DOMException("The operation was aborted.", "AbortError"); }) }).catch((e: unknown) => e);
    expect((aborted as DOMException).name).toBe("AbortError");
  });
});
