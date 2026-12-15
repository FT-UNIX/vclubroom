import { describe, expect, it } from "vitest";
import { uniqueById } from "./CommunityTab";

describe("Community's pages, flattened (#1669)", () => {
  it("shows a post once, where it first comes, when the pin changed between pages", () => {
    const pages = [[{ id: "pinned" }, { id: "a" }], [{ id: "b" }, { id: "pinned" }, { id: "c" }]];
    expect(uniqueById(pages.flat()).map((p) => p.id)).toEqual(["pinned", "a", "b", "c"]);
  });
});
