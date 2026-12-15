import { describe, expect, it, vi } from "vitest";
import robots from "./robots";

// The pages pull in client code and the session; only their metadata is read here
vi.mock("../server/session", () => ({ requireMe: vi.fn() }));

describe("what search engines may read (NS-1, #1457)", () => {
  it("opens the public pages and keeps the API, login, token pages and invites out", () => {
    expect(robots().rules).toEqual({
      userAgent: "*",
      allow: ["/", "/clubs", "/clubs/*/about", "/rules", "/privacy", "/status", "/whats-new", "/developers"],
      disallow: ["/api/", "/login", "/reset-password", "/sign-in-link", "/invite/", "/cant-log-in"],
    });
  });

  it("marks the account pages noindex, and the token pages no-referrer", async () => {
    const pages = {
      login: await import("./login/page"),
      twoFactor: await import("./login/two-factor/page"),
      forgot: await import("./forgot-password/page"),
      reset: await import("./reset-password/page"),
      signInLink: await import("./sign-in-link/page"),
      cantLogIn: await import("./cant-log-in/page"),
      newClub: await import("./clubs/new/page"),
    };
    for (const [name, page] of Object.entries(pages)) expect([name, page.metadata.robots]).toEqual([name, { index: false }]);
    expect(pages.reset.metadata.referrer).toBe("no-referrer");
    expect(pages.signInLink.metadata.referrer).toBe("no-referrer");
  });
});
