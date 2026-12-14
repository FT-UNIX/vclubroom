import { describe, expect, it } from "vitest";
import { privacyMarkdown, PRIVACY, SHIPPED } from "./privacyText";

describe("/privacy's text (#1593, U-304 A)", () => {
  it("has every section, and never a bracketed note", () => {
    const md = privacyMarkdown();
    for (const section of PRIVACY) expect(md).toContain(`## ${section.heading}`);
    expect(md).not.toMatch(/\[needs|\[if |\{|PV-\d|#\d{3,}/);
  });

  it("promises a line only when what makes it true has shipped, else its other wording or nothing", () => {
    const now = privacyMarkdown([]);
    expect(now).not.toContain("If you're in the Piscine");
    expect(now).not.toContain("Online status");
    expect(now).not.toContain("support@clubroom.ft-unix.club");
    expect(now).not.toContain("Moderation and audit log entries");                    // PV-2: the purge on Rust
    expect(privacyMarkdown(["PV-2"])).toContain("- **Moderation and audit log entries:** 1 year.");
    expect(now).toContain("**Server logs:** kept for up to 14 days");                   // P1593-1: always said
    expect(now).toContain("**Help & feedback requests:** kept until we delete them, at most 1 year after the request is closed.");
    expect(now).toContain("A \"Can't log in\" request's email address is also held for up to 2 days");   // the rest of the line stays

    const later = privacyMarkdown(["#1309", "#1566", "#1246"]);
    expect(later).toContain("**If you're in the Piscine:**");
    expect(later).toContain("**Help & feedback requests:** kept for 1 year after the request is closed, then deleted.");
    expect(later).toContain("- **Online status** shows only to friends");
  });

  it("ships with nothing claimed that hasn't merged (filled at the tag)", () => {
    expect(SHIPPED).toEqual([]);
  });
});
