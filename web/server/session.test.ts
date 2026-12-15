import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const forbidden = vi.fn(() => { throw new Error("forbidden"); });
vi.mock("next/navigation", () => ({ forbidden, redirect: vi.fn(), unstable_rethrow: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
let me: unknown = null;
vi.mock("./api", () => ({ serverApi: async () => ({ GET: async () => ({ data: me }) }) }));

afterEach(() => { vi.clearAllMocks(); vi.resetModules(); });

async function admin(who: unknown) {
  me = who;
  const { requireAdmin } = await import("./session");
  return requireAdmin();
}

describe("admin pages on the server (NX-6, #1716)", () => {
  it("let a held-back admin through, so the layout shows their setup step", async () => {
    await expect(admin({ id: "a", admin: false, twoFactorSetupRequired: true })).resolves.toBeUndefined();
    await expect(admin({ id: "a", admin: false, adminSetup: "TWO_FACTOR" })).resolves.toBeUndefined();
    await expect(admin({ id: "a", admin: false, adminSetup: "ACCOUNT" })).resolves.toBeUndefined();
    expect(forbidden).not.toHaveBeenCalled();
  });

  it("still give a member the 403 page, and an admin the page", async () => {
    await expect(admin({ id: "m", admin: false })).rejects.toThrow("forbidden");
    await expect(admin({ id: "a", admin: true })).resolves.toBeUndefined();
  });
});
