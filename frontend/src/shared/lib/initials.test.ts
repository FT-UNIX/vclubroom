import { describe, expect, it } from "vitest";
import { firstGrapheme, initialsOf } from "./initials";

describe("initials by grapheme (R8C-22, #1849)", () => {
  it("never splits an emoji or a decomposed letter", () => {
    expect(initialsOf("Ana Silva")).toBe("AS");
    expect(initialsOf("🎮 Gamers")).toBe("🎮G");
    expect(initialsOf("👩‍💻 Code Club")).toBe("👩‍💻C");                       // a joined emoji stays one
    expect(firstGrapheme("Álvaro")).toBe("Á");                     // Á as A + accent
    expect(initialsOf("")).toBe("");
  });
});
