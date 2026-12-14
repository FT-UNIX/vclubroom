import { describe, expect, it } from "vitest";
import { isAnimated, nameFrom, problemWith, typedName } from "./prepare";

const bytes = (...parts: (string | number[])[]) =>
  new Uint8Array(parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p)));
const frame = [0x21, 0xf9, 0x04, 0, 0, 0, 0, 0];

describe("emoji images (E39-S01)", () => {
  it("tells animated GIF, WebP and PNG from still ones", () => {
    expect(isAnimated(bytes("GIF89a", frame, [0x2c]), "image/gif")).toBe(false);
    expect(isAnimated(bytes("GIF89a", frame, [0x2c], frame, [0x2c]), "image/gif")).toBe(true);
    expect(isAnimated(bytes("RIFF", [0, 0, 0, 0], "WEBPVP8X", [0, 0, 0, 0], "ANIM"), "image/webp")).toBe(true);
    expect(isAnimated(bytes("RIFF", [0, 0, 0, 0], "WEBPVP8 ", [0, 0, 0, 0]), "image/webp")).toBe(false);
    expect(isAnimated(bytes([0x89], "PNG", [13, 10, 26, 10], "....IHDR....acTL"), "image/png")).toBe(true);
    expect(isAnimated(bytes([0x89], "PNG", [13, 10, 26, 10], "....IHDR....IDAT....acTL"), "image/png")).toBe(false);
  });

  it("checks type and size, and suggests a name from the file", () => {
    expect(problemWith(new File(["x"], "a.jpg", { type: "image/jpeg" }))).toBe("a.jpg can't be an emoji. Use PNG, GIF or WebP.");
    expect(problemWith(new File([new Uint8Array(300 * 1024)], "a.png", { type: "image/png" }))).toBe("a.png is too big. Emoji can be up to 256 KB.");
    expect(problemWith(new File(["x"], "a.png", { type: "image/png" }))).toBeNull();
    expect(nameFrom("Party Parrot!.gif")).toBe("party_parrot");
    expect(typedName("Party Parrot-2!")).toBe("party_parrot_2");                                  // mapped, not swallowed
  });
});
