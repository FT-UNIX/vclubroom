import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ connection: vi.fn(async () => {}) }));
vi.mock("next/cache", () => ({ cacheTag: vi.fn(), cacheLife: vi.fn(), revalidateTag: vi.fn() }));

afterEach(() => { vi.unstubAllGlobals(); });

describe("/status's data (G-7, #1612)", () => {
  it("is fetched for the request with no-store, never a kept copy", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ services: [] }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const { liveData } = await import("./public");
    const data = await liveData([[["status"], "/api/public/status"]]);
    expect(data?.notFound).toBe(false);
    expect((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].cache).toBe("no-store");
  });
});
