import { afterEach, describe, expect, it, vi } from "vitest";
import { serverApi } from "./api";

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ connection: vi.fn(async () => {}) }));
let incoming = new Headers();
vi.mock("next/headers", () => ({
  cookies: async () => ({ toString: () => "SESSION=s", get: () => undefined }),
  headers: async () => incoming,
}));

afterEach(() => vi.unstubAllGlobals());

async function sent(headers: Record<string, string>): Promise<Headers> {
  incoming = new Headers(headers);
  const fetchMock = vi.fn(async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);
  await (await serverApi()).GET("/api/me");
  return (fetchMock.mock.calls[0] as unknown as [Request])[0].headers;
}

describe("the server's API calls (#1467)", () => {
  it("carry the visitor's address, and say a router prefetch is background work", async () => {
    const prefetch = await sent({ "x-forwarded-for": "203.0.113.7", "next-router-prefetch": "1" });
    expect(prefetch.get("cf-connecting-ip")).toBe("203.0.113.7");
    expect(prefetch.get("x-vc-background")).toBe("1");
    const page = await sent({ "x-forwarded-for": "203.0.113.7" });
    expect(page.get("x-vc-background")).toBeNull();
  });
});
