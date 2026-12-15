import { describe, expect, it } from "vitest";
import { noticeLink } from "./noticeLink";

describe("where a notice opens (MS-14, #1070)", () => {
  it("is its link, else the Notifications page at that notice", () => {
    expect(noticeLink({ id: "n1", link: "/c/chess" })).toBe("/c/chess");
    expect(noticeLink({ id: "n1", link: null as never })).toBe("/notifications?notice=n1");
    expect(noticeLink({})).toBe("/notifications");
  });
});
