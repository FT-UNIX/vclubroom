import { afterEach, describe, expect, it } from "vitest";
import { resetSignedInAsForTests, setSignedInAs } from "@/shared/lib/signedInAs";
import { readDraft, readReply, resetDraftsForTests, writeDraft, writeReply } from "./placeDrafts";

afterEach(() => {
  sessionStorage.clear();
  resetSignedInAsForTests();
  resetDraftsForTests();
});

describe("placeDrafts (F408-1)", () => {
  it("keeps a draft and a reply quote for the person who wrote them, never the next one in this tab", () => {
    setSignedInAs("ada");
    writeDraft("c1", "half a thought");
    writeReply("c1", { id: "m1" });
    expect(readDraft("c1")).toBe("half a thought");

    setSignedInAs("bea");                            // Ada logs out, Bea logs in: the same channel, an empty composer
    expect(readDraft("c1")).toBe("");
    expect(readReply("c1")).toBeNull();

    setSignedInAs("ada");
    expect(readDraft("c1")).toBe("half a thought");
    expect(readReply<{ id: string }>("c1")?.id).toBe("m1");
  });

  it("keeps nothing while nobody is logged in", () => {
    setSignedInAs(null);
    writeDraft("c1", "anything");
    expect(sessionStorage.length).toBe(0);
    expect(readDraft("c1")).toBe("");
  });

  it("moves the old keys once to the person the page loaded as (SO-1, #1359)", () => {
    sessionStorage.setItem("clubroom.draft.c1", "before the deploy");
    sessionStorage.setItem("clubroom.reply.c1", JSON.stringify({ id: 3 }));
    setSignedInAs("ana");
    expect(readDraft("c1")).toBe("before the deploy");
    expect(readReply("c1")).toEqual({ id: 3 });
    expect(sessionStorage.getItem("clubroom.draft.c1")).toBeNull();
    expect(sessionStorage.getItem("clubroom.reply.c1")).toBeNull();
  });

  it("drops the old keys when the page loaded logged out or as someone else, since they may not be theirs", () => {
    sessionStorage.setItem("clubroom.draft.c1", "someone's");
    setSignedInAs(null);                                         // loaded logged out, then bea logged in
    setSignedInAs("bea");
    expect(readDraft("c1")).toBe("");
    expect(sessionStorage.getItem("clubroom.draft.c1")).toBeNull();
  });
});
