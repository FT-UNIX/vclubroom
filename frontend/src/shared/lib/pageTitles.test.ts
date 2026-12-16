import { describe, expect, it } from "vitest";
import { sectionTitle } from "@/app/settings/sections";
import { docTitle, PAGE_TITLES } from "./pageTitles";

describe("one titles map for both apps (PW-1, #1613)", () => {
  it("names settings sections from SECTIONS, never apart from them", () => {
    expect(docTitle(sectionTitle("security"))).toBe("Settings › Account and security · Clubroom");   // never "Security"
    expect(docTitle(sectionTitle("privacy"))).toBe("Settings › Privacy · Clubroom");                 // not /privacy's
    expect(docTitle(sectionTitle("notifications"))).toBe("Settings › Notification settings · Clubroom");   // #1390: its heading; not /notifications'
    expect(sectionTitle("nope")).toBe("Settings");
  });

  it("writes a page's title as usePageTitle does", () => {
    expect(docTitle(PAGE_TITLES.createClub)).toBe("Start a club · Clubroom");
    expect(docTitle(PAGE_TITLES.profileUnavailable)).toBe("Profile isn't available · Clubroom");
  });
});
