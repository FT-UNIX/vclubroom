import type { DehydratedState } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ toString: () => "SESSION=ana", get: () => undefined }),
  headers: async () => new Headers(),
}));

const { notificationsPage } = await import("./notifications");
const data = (state: DehydratedState) => Object.fromEntries(state.queries.map((q) => [JSON.stringify(q.queryKey), q.state.data]));

afterEach(() => vi.unstubAllGlobals());

describe("notificationsPage (#827)", () => {
  it("seeds the All list's first page, as useNotifications keeps an infinite query", async () => {
    const page = { items: [{ id: "n1" }], nextCursor: "c2" };
    const fetch = vi.fn(async () => new Response(JSON.stringify(page), { headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetch);
    expect(data(await notificationsPage())).toEqual({ '["notifications",{"unreadOnly":false}]': { pages: [page], pageParams: [undefined] } });
    const asked = new URL((fetch.mock.calls[0] as unknown as [Request])[0].url);
    expect(asked.pathname).toBe("/api/notifications");
    expect(Object.fromEntries(asked.searchParams)).toEqual({ unreadOnly: "false", limit: "20" });
  });

  it("leaves the list out when the API fails, never seeding it as empty: the browser asks", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 503 })));
    expect((await notificationsPage()).queries).toEqual([]);
  });
});
