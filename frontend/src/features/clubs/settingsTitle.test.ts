import { describe, expect, it } from "vitest";
import { settingsTitle } from "./settingsTabs";

/** Round 11: a club settings tab names itself in the browser tab, "Invite links · Robot Lab · Clubroom". */
describe("settingsTitle", () => {
  it("names the settings page, or Club settings for the rest", () => {
    expect(settingsTitle("settings/invites")).toBe("Invite links");
    expect(settingsTitle("settings/roles?x=1")).toBe("Roles");
    expect(settingsTitle("settings")).toBe("Club settings");
    expect(settingsTitle("settings/unknown")).toBe("Club settings");
  });
});
