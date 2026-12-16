import { describe, expect, it } from "vitest";
import { conversationName } from "./names";

const me = { id: "u-me", login: "me", displayName: "Me Myself" };
const [carol, dave, eve, finn] = ["Carol Silva", "Dave Costa", "Eve Lopes", "Finn Rocha"].map((n, i) => ({ id: `u${i}`, login: n.split(" ")[0]!.toLowerCase(), displayName: n }));

describe("conversation names (E58-S06)", () => {
  it("shows only the others, never the viewer", () => {
    expect(conversationName({ kind: "DIRECT", people: [me, carol] }, me.id)).toBe("Carol Silva");
    expect(conversationName({ kind: "GROUP", people: [carol, me, dave] }, me.id)).toBe("Carol and Dave");
    expect(conversationName({ kind: "GROUP", people: [carol, dave, eve] }, me.id)).toBe("Carol, Dave and Eve");
    expect(conversationName({ kind: "GROUP", people: [me, carol, dave, eve, finn] }, me.id)).toBe("Carol, Dave and 2 others");
    expect(conversationName({ kind: "GROUP", title: "Shell project", people: [carol, dave] }, me.id)).toBe("Shell project");
    expect(conversationName({ kind: "GROUP", people: [me] }, me.id)).toBe("Nobody else here");
    expect(conversationName({ kind: "DIRECT", people: [me, { id: "u9", login: "rita", displayName: "Rita", deleted: true } as never] }, me.id))
      .toBe("Deleted account");                                                                          // DM-2 (#1455, DB-10)
  });
});
