import { AsyncLocalStorage } from "node:async_hooks";
import type { DehydratedState } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

// One fake request per run, as Next scopes cookies() to the request rendering
const request = new AsyncLocalStorage<string>();
vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ toString: () => request.getStore() ?? "", get: () => undefined }),
  headers: async () => new Headers(),
}));

const { shellCounts, SHELL_COUNT_TIMEOUT_MS } = await import("./shell");

const MEMBERS: Record<string, { requests: unknown; conversations: unknown; unread: number }> = {
  "SESSION=ana": { requests: { received: [{ id: "for-ana" }], sent: [] }, conversations: [{ id: "ana-chat", unread: 1 }], unread: 3 },
  "SESSION=bo": { requests: { received: [], sent: [{ id: "from-bo" }] }, conversations: [{ id: "bo-chat", unread: 0 }], unread: 0 },
};

/** The API: answers as whoever the cookie says, Ana's answers slower than Bo's so the two runs interleave. */
function api(override?: (path: string, init: RequestInit | undefined) => Promise<Response> | undefined) {
  vi.stubGlobal("fetch", vi.fn(async (input: Request, init?: RequestInit) => {
    const path = new URL(input.url).pathname;
    const special = override?.(path, { signal: input.signal, ...init });
    if (special) return special;
    const member = MEMBERS[input.headers.get("cookie") ?? ""];
    if (!member) return new Response(null, { status: 401 });
    await new Promise((r) => setTimeout(r, input.headers.get("cookie") === "SESSION=ana" ? 30 : 5));
    const body = path === "/api/me/friend-requests" ? member.requests
      : path === "/api/notifications/unread-count" ? { count: member.unread } : member.conversations;
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  }));
}

const data = (state: DehydratedState) => Object.fromEntries(state.queries.map((q) => [JSON.stringify(q.queryKey), q.state.data]));

afterEach(() => vi.unstubAllGlobals());

describe("shellCounts (E59-S12)", () => {
  it("gives each member their own counts, even rendering at the same time: per request, never a shared cache", async () => {
    api();
    const [ana, bo] = await Promise.all([request.run("SESSION=ana", shellCounts), request.run("SESSION=bo", shellCounts)]);
    expect(data(ana)).toEqual({ '["friends","requests"]': MEMBERS["SESSION=ana"].requests, '["conversations","list"]': MEMBERS["SESSION=ana"].conversations,
      '["notifications","unread-count"]': 3 });                             // the number, as useUnreadCount keeps it
    expect(data(bo)).toEqual({ '["friends","requests"]': MEMBERS["SESSION=bo"].requests, '["conversations","list"]': MEMBERS["SESSION=bo"].conversations,
      '["notifications","unread-count"]': 0 });
    // and again in turn: nothing of Ana's is left for Bo
    expect(data(await request.run("SESSION=bo", shellCounts))).toEqual(data(bo));
  });

  it("never shows one member's counts to the next, even when the next one's fail", async () => {
    api();
    await request.run("SESSION=ana", shellCounts);
    api(() => Promise.resolve(new Response("{}", { status: 503 })));
    expect((await request.run("SESSION=bo", shellCounts)).queries).toEqual([]);
  });

  it("leaves out a count that fails, never seeding it as none: the browser asks", async () => {
    api((path) => (path === "/api/conversations" ? Promise.resolve(new Response("{}", { status: 500 })) : undefined));
    const state = await request.run("SESSION=ana", shellCounts);
    expect(Object.keys(data(state))).toEqual(['["friends","requests"]', '["notifications","unread-count"]']);
  });

  it("doesn't hold the page for a slow count", async () => {
    api((path, init) => (path === "/api/me/friend-requests" ? new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
    }) : undefined));
    const started = performance.now();
    const state = await request.run("SESSION=ana", shellCounts);
    expect(performance.now() - started).toBeLessThan(SHELL_COUNT_TIMEOUT_MS + 200);
    expect(Object.keys(data(state))).toEqual(['["conversations","list"]', '["notifications","unread-count"]']);
  });
});
