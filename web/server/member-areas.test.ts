import { readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isMemberPath, MEMBER_AREAS } from "./member-areas";

describe("member areas", () => {
  it("list every folder of app/(member), so the proxy redirects for all of them", () => {
    const folders = readdirSync(path.join(import.meta.dirname, "../app/(member)"), { withFileTypes: true })   // jsdom: no file: URLs
      .filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    expect([...MEMBER_AREAS].sort()).toEqual(folders.sort());
  });

  it("match whole segments only", () => {
    expect(isMemberPath("/notifications")).toBe(true);
    expect(isMemberPath("/notifications/settings")).toBe(true);
    expect(isMemberPath("/notificationsx")).toBe(false);
    expect(isMemberPath("/login")).toBe(false);
  });
});
