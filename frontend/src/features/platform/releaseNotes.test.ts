import { describe, expect, it } from "vitest";
import { ALL, GUARDS, loggedOutOnceShows, notesFor, sessionsEndAt, SHIPPED } from "./releaseNotes";

describe("release notes (#1562)", () => {
  it("show a guarded line only once what it needs has shipped, and one of two alternatives", () => {
    const now = notesFor("v1.5.0", ["#375"])!;
    const everyone = now.sections.find((s) => s.audience === "everyone")!.lines.map((l) => l.md);
    expect(everyone.some((l) => l.startsWith("**Pause at night.**"))).toBe(false);                 // #1315 not shipped
    expect(everyone.filter((l) => l.startsWith("**Screen readers.**"))).toHaveLength(1);
    expect(everyone.find((l) => l.startsWith("**Screen readers.**"))).toContain("read out one at a time");
    const without = notesFor("1.5.0", [])!.sections[0]!.lines.map((l) => l.md);
    expect(without.find((l) => l.startsWith("**Screen readers.**"))).toBe("**Screen readers.** Every page announces its name, and buttons say what they do.");
    const admins = notesFor("1.5.0", ["#1251"])!.sections.find((s) => s.audience === "admins")!.lines.map((l) => l.md);
    expect(admins.some((l) => l.startsWith("**Other admins are told.**"))).toBe(true);
    expect(admins.some((l) => l.startsWith("**Disabling pauses access.**"))).toBe(false);          // needs U-242, U-243 too
  });

  it("have none for a release without notes", () => {
    expect(notesFor("1.4.3")).toBeNull();
  });

  it("show Logged out once? from the session end for 14 days only", () => {
    const end = "2027-01-19T10:00:00Z";
    expect(loggedOutOnceShows(Date.parse(end) - 1, end)).toBe(false);
    expect(loggedOutOnceShows(Date.parse(end) + 1, end)).toBe(true);
    expect(loggedOutOnceShows(Date.parse(end) + 14 * 86_400_000, end)).toBe(false);
    expect(loggedOutOnceShows(Date.now(), null)).toBe(false);
  });

  it("lists the merged #1565 (P1562-1): Club links ask first", () => {
    expect(notesFor("1.5.0")!.sections[0]!.lines.some((l) => l.md.startsWith("**Club links ask first.**"))).toBe(true);
  });

  it("takes the session end from the server's changelog when it says, else the constant (SWW-4)", () => {
    expect(sessionsEndAt({ sessionsEndAt: "2027-01-19T10:00:00Z" })).toBe("2027-01-19T10:00:00Z");
    expect(sessionsEndAt({ sessionsEndAt: null })).toBeNull();                       // LOGGED_OUT_ONCE_FROM is null today
    expect(sessionsEndAt(undefined)).toBeNull();
  });

  it("names only known guards, in every line and in SHIPPED", () => {
    const named = ALL.flatMap((notes) => notes.sections.flatMap((section) => section.lines.flatMap((line) => [...(line.needs ?? []), ...(line.unless ?? [])])));
    for (const key of [...named, ...SHIPPED]) expect(GUARDS, `unknown guard ${key}`).toContain(key);
  });

  it("guards the lines main doesn't do yet (#1246, #1393, #1549, #1614)", () => {
    const now = notesFor("1.5.0", [])!;
    const all = now.sections.flatMap((s) => s.lines.map((l) => l.md));
    expect(all.some((l) => l.startsWith("**Who sees you online.**"))).toBe(false);
    expect(all.some((l) => l.startsWith("**Close your club yourself.**"))).toBe(false);
    expect(all.some((l) => l.startsWith("**Leaving a club says what happens.**"))).toBe(false);
    expect(all.filter((l) => l.startsWith("**Phone chat.**"))).toEqual(["**Phone chat.** Long-press a message for its actions; messages and toasts stay above the keyboard."]);
    const later = notesFor("1.5.0", ["#1614"])!.sections.flatMap((s) => s.lines.map((l) => l.md));
    expect(later.filter((l) => l.startsWith("**Phone chat.**"))).toHaveLength(1);
    expect(later.find((l) => l.startsWith("**Phone chat.**"))).toContain("Back closes sheets first");
  });

  it("shows today's lines from main's SHIPPED, and holds one whose server half is still to come (WN-1, WN-2, #1737)", () => {
    const md = JSON.stringify(notesFor("1.5.0"));
    expect(md).toContain("Live updates come back by themselves.");
    expect(md).toContain("Pin an announcement.");
    expect(md).toContain("Buttons say what's missing.");                          // WN-1: #1702
    expect(md).not.toContain("Personal tokens expire.");                           // #1140-server: no marker yet
    expect(JSON.stringify(notesFor("1.5.0", [...SHIPPED, "#1140-server"]))).toContain("Personal tokens expire.");
  });

  it("says the update bar, finishes and the 2-hour report push only once they've shipped (RN-1..RN-3, #1760)", () => {
    const without = JSON.stringify(notesFor("1.5.0", []));
    expect(without).not.toContain("When Clubroom updates,");                       // RN-1: the Next app's bar is #1752
    expect(without).not.toContain("Your finishes, your choice.");                  // RN-2: #1750
    expect(without).toContain("a notification for each new report.");             // RN-3: the short line
    expect(without).not.toContain("waited 2 hours");
    const all = JSON.stringify(notesFor("1.5.0", ["#1743", "#1750", "#1752"]));
    expect(all).toContain("When Clubroom updates,");
    expect(all).toContain("Your finishes, your choice.");
    expect(all).toContain("and admins when one has waited 2 hours.");
    expect(all).not.toContain("a notification for each new report.\"");          // one report line, never both
  });
});
