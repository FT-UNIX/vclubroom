import type { DehydratedState } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ toString: () => "SESSION=ana", get: () => undefined }),
  headers: async () => new Headers(),
}));

const { eventPage } = await import("./event");
const data = (state: DehydratedState | null) => Object.fromEntries((state?.queries ?? []).map((q) => [JSON.stringify(q.queryKey), q.state.data]));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const ID = "6f1c2d3e-4a5b-4c6d-8e9f-0a1b2c3d4e5f";

afterEach(() => vi.unstubAllGlobals());

describe("eventPage (PF-2, #1734)", () => {
  it("seeds the event with its counts, its club and who's coming", async () => {
    const event = { id: ID, title: "Robot night", clubSlug: "robot-lab", goingCount: 4, interestedCount: 2 };
    const club = { id: "c1", slug: "robot-lab", status: "ACTIVE" };
    const attendees = [{ user: { id: "u1" }, status: "GOING" }];
    vi.stubGlobal("fetch", vi.fn(async (request: Request) => {
      const path = new URL(request.url).pathname;
      return json(path === `/api/events/${ID}` ? event : path === "/api/clubs/robot-lab" ? club : path === `/api/events/${ID}/attendees` ? attendees : {}, 200);
    }));
    expect(data(await eventPage(ID))).toEqual({
      [`["event","${ID}"]`]: event,
      '["club","robot-lab"]': club,
      [`["event","${ID}","attendees"]`]: attendees,
    });
  });

  it("leaves out who's coming when that request fails, never seeding an empty list (P1733-1)", async () => {
    const event = { id: ID, title: "Robot night", clubSlug: "robot-lab" };
    vi.stubGlobal("fetch", vi.fn(async (request: Request) => {
      const path = new URL(request.url).pathname;
      if (path === `/api/events/${ID}/attendees`) throw new TypeError("fetch failed");
      if (path === "/api/clubs/robot-lab") return new Response(null, { status: 204 });
      return json(event);
    }));
    expect(Object.keys(data(await eventPage(ID)))).toEqual([`["event","${ID}"]`]);
  });

  it("seeds nothing for an event the API refuses, so the page says so as before", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ status: 404, code: "EVENT_NOT_FOUND" }, 404)));
    expect(await eventPage(ID)).toBeNull();
  });

  it("asks nothing for an address that isn't an event id", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect(await eventPage("not-an-id")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});
