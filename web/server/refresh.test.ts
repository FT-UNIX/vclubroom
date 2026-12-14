import { beforeEach, describe, expect, it, vi } from "vitest";
import { revalidateTag } from "next/cache";
import { refreshPublicPages } from "./refresh";

vi.mock("next/cache", () => ({ revalidateTag: vi.fn() }));
vi.mock("./public", () => ({ nextGeneration: vi.fn(), PUBLIC_TAG: "public" }));
vi.mock("./club-exists", () => ({ forgetClubs: vi.fn() }));

beforeEach(() => { delete (globalThis as { __clubroomRefreshedAt?: number }).__clubroomRefreshedAt; vi.clearAllMocks(); });

describe("refreshing the public pages (#1467)", () => {
  it("drops the shared copy at most once per 10 s", () => {
    expect(refreshPublicPages(1_000)).toBe(true);
    expect(refreshPublicPages(5_000)).toBe(false);
    expect(refreshPublicPages(10_999)).toBe(false);
    expect(refreshPublicPages(11_000)).toBe(true);
    expect(revalidateTag).toHaveBeenCalledTimes(2);
  });
});
