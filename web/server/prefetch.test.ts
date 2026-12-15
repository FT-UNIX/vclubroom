import { describe, expect, it, vi } from "vitest";
import { ApiError } from "@/shared/api/errors";

vi.mock("server-only", () => ({}));
vi.mock("./api", () => ({ serverApi: async () => ({}) }));

describe("server prefetches (NX-6, #1716)", () => {
  it("leave out a held-back admin's 403s (TWO_FACTOR_REQUIRED, PASSWORD_CHANGE_REQUIRED) for the browser, never the error page", async () => {
    const { prefetch } = await import("./prefetch");
    const state = await prefetch([
      [["admin", "people"], async () => { throw new ApiError(403, { status: 403, code: "TWO_FACTOR_REQUIRED" } as never); }],
      [["admin", "stats"], async () => { throw new ApiError(403, { status: 403, code: "PASSWORD_CHANGE_REQUIRED" } as never); }],
      [["me", "clubs"], async () => [{ id: "c1" }]],
    ]);
    expect(state.queries.map((q) => q.queryKey)).toEqual([["me", "clubs"]]);
  });
});
