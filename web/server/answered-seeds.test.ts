import type { DehydratedState } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("next/navigation", () => ({ permanentRedirect: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ toString: () => "SESSION=ana", get: () => undefined }),
  headers: async () => new Headers(),
}));

const { clubPage } = await import("./club");
const { peoplePage } = await import("./people");
const { myTickets } = await import("./support");
const keys = (state: DehydratedState | undefined) => (state?.queries ?? []).map((q) => JSON.stringify(q.queryKey)).sort();
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const noData = () => new Response(null, { status: 204 });

afterEach(() => vi.unstubAllGlobals());

/** The API answering each path, by its end: a body, or nothing (204). */
function answering(answers: Record<string, unknown>) {
  vi.stubGlobal("fetch", vi.fn(async (request: Request) => {
    const path = new URL(request.url).pathname;
    const hit = Object.keys(answers).find((end) => path.endsWith(end));
    return hit === undefined || answers[hit] === undefined ? noData() : json(answers[hit]);
  }));
}

describe("server seeds never take a request that answered nothing for an empty list (P1733-1)", () => {
  it("a club's home: the feed and goals that answered nothing are left to the browser", async () => {
    answering({ "/api/clubs/robot-lab": { id: "c1", slug: "robot-lab" }, "/events": [], "/busy": [] });
    const seeded = keys(await clubPage("robot-lab", "home"));
    expect(seeded).toHaveLength(2);                                   // the events and who's busy, both []
    expect(seeded.some((k) => /feed|goal/.test(k))).toBe(false);
  });

  it("Community: posts that answered nothing aren't seeded as a page of nothing", async () => {
    answering({ "/api/community/topics": [{ slug: "lounge" }] });
    const seeded = keys(await peoplePage("community", undefined as never));
    expect(seeded).toHaveLength(1);
    expect(seeded[0]).toContain("topics");
  });

  it("Support: my requests that answered nothing are left to the page", async () => {
    answering({});
    expect(keys(await myTickets())).toEqual([]);
  });
});
