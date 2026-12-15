import { describe, expect, it } from "vitest";
import { describeScope, describeScopes, expiresAt } from "./scopes";

describe("token scopes and expiry", () => {
  const now = new Date("2026-10-30T12:00:00Z");

  it("expires after a number of days or at the end of a chosen day, never \"never\" (#1140)", () => {
    expect(expiresAt("30", "", now)).toBe("2026-11-29T12:00:00.000Z");
    expect(expiresAt("365", "", now)).toBe("2027-10-30T12:00:00.000Z");
    expect(new Date(expiresAt("date", "2026-12-24", now) ?? "").getDate()).toBe(24);
    expect(expiresAt("1", "", now)).toBe("2026-10-31T12:00:00.000Z");
  });

  it("describes scopes by area, in the areas' order", () => {
    expect(describeScopes(["forum:write", "profile:read", "forum:read"])).toBe("Profile: read · Forum: read, write");
    expect(describeScopes([])).toBe("");
  });

  it("describes a first-party platform's sign-in scope (E28-S03)", () => {
    expect(describeScope("uc-os:connect")?.area).toBe("Log in with Clubroom");
    expect(describeScopes(["uc-os:connect", "forum:read"])).toBe("Forum: read · Log in with Clubroom: know who you are");
  });

  it("describes any app's sign-in once, also next to a first-party one (E31-S01)", () => {
    expect(describeScopes(["openid", "forum:read"])).toBe("Forum: read · Log in with Clubroom: know who you are");
    expect(describeScopes(["openid", "uc-os:connect"])).toBe("Log in with Clubroom: know who you are");
  });

  it("describes the clubs and roles scope (E31-S02)", () => {
    expect(describeScope("clubs:roles")?.area).toBe("Your clubs");
    expect(describeScopes(["openid", "clubs:roles"])).toBe("Log in with Clubroom: know who you are · Your clubs: know your roles");
  });
});
