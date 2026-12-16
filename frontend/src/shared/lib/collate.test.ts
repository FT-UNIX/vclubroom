import { describe, expect, it } from "vitest";
import { byName } from "./collate";

describe("byName (PT-28)", () => {
  it("sorts accents with their letter, ignores case, and puts numbers in order", () => {
    expect(["Zeca", "Ásia", "bruno", "Ana", "Élia", "Room 10", "Room 2"].sort(byName))
      .toEqual(["Ana", "Ásia", "bruno", "Élia", "Room 2", "Room 10", "Zeca"]);
  });
});
