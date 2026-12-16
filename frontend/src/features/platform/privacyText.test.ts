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

  it("says which names stay after deletion: the admin log's, and others' notifications' (#1850)", () => {
    const log = "- **Clubroom's admin log:** entries made before your account was deleted keep your name, so what admins did stays traceable.";
    expect(privacyMarkdown(["PV-2"])).toContain(`${log} They're kept for 1 year, then deleted.`);
    expect(privacyMarkdown([])).toContain(`${log} They're kept until the log's own retention deletes them.`);   // before PV-2
    expect(privacyMarkdown([])).not.toContain("kept for 1 year, then deleted");
    const notices = "- **Notifications other people already got:** if one names you (for example \"Ana Silva commented on your post\"), it keeps your name until it's removed, 90 days after it was sent.";
    for (const md of [privacyMarkdown([]), privacyMarkdown(["PV-2"])]) {
      expect(md).toContain(notices);
      expect(md.indexOf("**What you wrote:**")).toBeLessThan(md.indexOf("**Clubroom's admin log:**"));   // right after it
      expect(md.indexOf("**Clubroom's admin log:**")).toBeLessThan(md.indexOf("**Notifications other people already got:**"));
    }
  });

  it("claims only keys its lines name (#1737: check-shipped keeps SHIPPED from main)", () => {
    const named = new Set(PRIVACY.flatMap((section) => section.blocks.flatMap((block) => block.parts.flatMap((part) => part.needs ?? []))));
    for (const key of SHIPPED) expect([...named], `SHIPPED names ${key}, which no line needs`).toContain(key);
  });

  it("shows what has merged by default (#1737: #1468's photo details, #1436's login end)", () => {
    const md = privacyMarkdown();
    expect(md).toContain("Photos you upload lose their location and camera details");
    expect(md).toContain("**When a login ends:**");
    expect(md).not.toContain("**Help & feedback requests:** kept for 1 year after the request is closed, then deleted.");   // #1566 not yet
  });
});
