import { describe, expect, it } from "vitest";
import { clubName, isolate, personName } from "./bidi";

const FSI = "⁨";
const PDI = "⁩";

describe("isolate (PT-8, #1233)", () => {
  it("wraps right-to-left names and names with no letters, and leaves the rest as they are", () => {
    expect(isolate("محمد علي")).toBe(`${FSI}محمد علي${PDI}`);
    expect(isolate("מועדון רובוטים")).toBe(`${FSI}מועדון רובוטים${PDI}`);
    expect(isolate("🤖🤖")).toBe(`${FSI}🤖🤖${PDI}`);
    expect(isolate("Ana Silva")).toBe("Ana Silva");
    expect(isolate("#random")).toBe("#random");
    expect(isolate("Study 02")).toBe("Study 02");
    expect(isolate("João Ñúñez")).toBe("João Ñúñez");
    expect(isolate("")).toBe("");
    expect(isolate(undefined)).toBeUndefined();
    expect(isolate(isolate("محمد"))).toBe(`${FSI}محمد${PDI}`);                  // never twice
  });

  it("keeps a sentence's own words where they belong around a right-to-left or emoji-only name", () => {
    const line = `${isolate("محمد علي")} removed a message by ${isolate("Ana Silva")}`;
    expect(line).toBe(`${FSI}محمد علي${PDI} removed a message by Ana Silva`);
    expect(`Leave ${isolate("🤖🤖")}?`).toBe(`Leave ${FSI}🤖🤖${PDI}?`);           // the question mark stays outside
  });
});

describe("personName (PD-1)", () => {
  it("is the name, else @login, else Deleted account; never Someone", () => {
    expect(personName({ displayName: "Ana Silva", login: "asilva" })).toBe("Ana Silva");
    expect(personName({ login: "asilva" })).toBe("@asilva");
    expect(personName({ displayName: "محمد", login: "m" })).toBe(`${FSI}محمد${PDI}`);
    expect(personName(null)).toBe("Deleted account");
    expect(personName({})).toBe("Deleted account");
  });

  it("clubName isolates a club's name", () => {
    expect(clubName({ name: "מועדון רובוטים" })).toBe(`${FSI}מועדון רובוטים${PDI}`);
    expect(clubName({ name: "Robot Lab" })).toBe("Robot Lab");
  });
});

describe("display only (PT-8)", () => {
  it("never touches an emoji token, even a name with no letters", async () => {
    const { emojiToken } = await import("@/shared/ui/customEmoji");
    expect(emojiToken("100")).toBe(":100:");
    expect(emojiToken("42")).toBe(":42:");
  });
});
