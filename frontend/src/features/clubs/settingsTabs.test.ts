import { describe, expect, it } from "vitest";
import { deniedSettingsTab, visibleSettingsTabs } from "./settingsTabs";

const founder = { member: true, owner: true, roles: [], permissions: ["CLUB_SETTINGS_MANAGE", "ROLE_MANAGE", "MEMBER_APPROVE"] } as never;

describe("club settings tabs while a club waits for approval (OC-1, #1475)", () => {
  it("are the founder's Profile only, and nothing for anyone else", () => {
    expect(visibleSettingsTabs(founder, "PENDING_APPROVAL").map((t) => t.path)).toEqual(["profile"]);
    expect(visibleSettingsTabs({ ...(founder as object), owner: false } as never, "PENDING_APPROVAL")).toEqual([]);
    // #1876 (CL-1): before approval the server says not an owner; being its founder opens the profile, and only it
    const notYet = { member: false, owner: false, roles: [], permissions: [] } as never;
    expect(visibleSettingsTabs(notYet, "PENDING_APPROVAL", true).map((t) => t.path)).toEqual(["profile"]);
    expect(deniedSettingsTab("/c/x/settings/profile", notYet, "PENDING_APPROVAL", true)).toBeNull();
    expect(deniedSettingsTab("/c/x/settings/roles", notYet, "PENDING_APPROVAL", true)?.path).toBe("roles");
    expect(visibleSettingsTabs(notYet, "ACTIVE", true)).toEqual([]);           // once active, membership decides
    expect(deniedSettingsTab("/c/x/settings/roles", founder, "PENDING_APPROVAL")?.path).toBe("roles");
    expect(deniedSettingsTab("/c/x/settings/profile", founder, "PENDING_APPROVAL")).toBeNull();
  });

  it("are every tab held once it's active", () => {
    expect(visibleSettingsTabs(founder, "ACTIVE").map((t) => t.path)).toContain("roles");
  });
});
