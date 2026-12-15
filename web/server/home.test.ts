import type { DehydratedState } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { calendarKeys, homeRange } from "@/features/calendar/keys";

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ toString: () => "SESSION=ana", get: () => undefined }),
  headers: async () => new Headers(),
}));

const { homeQueries, memberHome } = await import("./home");
const { prefetch } = await import("./prefetch");
const data = (state: DehydratedState) => Object.fromEntries(state.queries.map((q) => [JSON.stringify(q.queryKey), q.state.data]));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

afterEach(() => vi.unstubAllGlobals());

describe("memberHome (PF-1, #1733)", () => {
  it("seeds Home's first screen under the keys its hooks ask: clubs, Next up, requests, invitations, Today", async () => {
    const answers: Record<string, unknown> = {
      "/api/me/memberships": [{ clubId: "c1", status: "ACTIVE" }],
      "/api/calendar": [{ id: "e1", status: "SCHEDULED" }],
      "/api/me/club-requests": [],
      "/api/me/ownership-invitations": [{ id: "i1" }],
      "/api/me/goals/today": [{ goalId: "g1" }],
    };
    const asked: URL[] = [];
    vi.stubGlobal("fetch", vi.fn(async (request: Request) => {
      const url = new URL(request.url);
      asked.push(url);
      return json(answers[url.pathname]);
    }));
    const now = Date.parse("2026-12-15T18:42:00Z");
    const seeded = data(await prefetch(homeQueries(now)));
    expect(seeded).toEqual({
      '["me","memberships"]': answers["/api/me/memberships"],
      [JSON.stringify(calendarKeys.campus("mine", homeRange(now)))]: answers["/api/calendar"],
      '["me","club-requests"]': [],
      '["me","ownership-invitations"]': answers["/api/me/ownership-invitations"],
      '["goals","today"]': answers["/api/me/goals/today"],
    });
    const calendar = asked.find((url) => url.pathname === "/api/calendar")!;
    expect(Object.fromEntries(calendar.searchParams)).toEqual({ from: "2026-12-15T12:00:00.000Z", to: "2026-12-29T18:00:00.000Z", scope: "mine" });
  });

  it("leaves out a request that failed or answered nothing, never seeding it as an empty list (P1733-1)", async () => {
    vi.stubGlobal("fetch", vi.fn(async (request: Request) => {
      const path = new URL(request.url).pathname;
      if (path === "/api/me/memberships") throw new TypeError("fetch failed");       // the API unreachable
      if (path === "/api/calendar") return new Response(null, { status: 204 });      // an answer with no data
      return json([{ id: "x" }]);
    }));
    const seeded = data(await memberHome());
    expect(Object.keys(seeded).sort()).toEqual(['["goals","today"]', '["me","club-requests"]', '["me","ownership-invitations"]']);
  });

  it("leaves out what the API refuses: the browser asks, as before", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({}, 503)));
    expect((await memberHome()).queries).toEqual([]);
  });
});
