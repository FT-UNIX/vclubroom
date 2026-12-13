import { afterEach, describe, expect, it, vi } from "vitest";
import { setSignedInAs } from "@/shared/lib/signedInAs";
import { readDraft, readReply, writeDraft, writeReply } from "./placeDrafts";

afterEach(() => {
  sessionStorage.clear();
  setSignedInAs(undefined);
});

describe("placeDrafts (F408-1)", () => {
  it("keeps a draft and a reply quote for the person who wrote them, never the next one in this tab", () => {
    setSignedInAs("ada");
    writeDraft("c1", "half a thought");
    writeReply("c1", 41);
    expect(readDraft("c1")).toBe("half a thought");

    setSignedInAs("bea");                            // Ada logs out, Bea logs in: the same channel, an empty composer
    expect(readDraft("c1")).toBe("");
    expect(readReply("c1")).toBeNull();

    setSignedInAs("ada");
    expect(readDraft("c1")).toBe("half a thought");
    expect(readReply("c1")).toBe(41);
  });

  it("keeps only the replied message's id, never its text or author (#1436)", () => {
    setSignedInAs("ada");
    writeReply("c1", 41);
    expect(JSON.stringify(Object.fromEntries(Object.entries(sessionStorage)))).not.toMatch(/body|author/);
    sessionStorage.setItem(Object.keys(sessionStorage).find((k) => k.includes("reply."))!, JSON.stringify({ id: 7, body: "old format" }));
    expect(readReply("c1")).toBe(7);                     // a draft saved before this change still finds its message
    writeReply("c1", null);
    expect(readReply("c1")).toBeNull();
  });

  it("keeps nothing while nobody is logged in", () => {
    setSignedInAs(null);
    writeDraft("c1", "anything");
    expect(sessionStorage.length).toBe(0);
    expect(readDraft("c1")).toBe("");
  });

  it("moves drafts from before 1.5.0 (keyed by place alone) to the person logged in, never deleting them (RD-8, #1359)", async () => {
    vi.resetModules();                                   // a fresh page: nothing moved yet
    const signedIn = await import("@/shared/lib/signedInAs");
    const drafts = await import("./placeDrafts");
    sessionStorage.setItem("clubroom.draft.c1", "written before the update");
    sessionStorage.setItem("clubroom.reply.c1", JSON.stringify({ id: "m1" }));
    sessionStorage.setItem("clubroom.draft.c2", "older text");

    signedIn.setSignedInAs(undefined);
    expect(drafts.readDraft("c1")).toBe("");             // who's logged in isn't known yet: nothing is touched
    expect(sessionStorage.getItem("clubroom.draft.c1")).toBe("written before the update");

    signedIn.setSignedInAs("ada");
    sessionStorage.setItem("clubroom:u:ada:draft.c2", "newer text");     // a newer draft of hers wins
    expect(drafts.readDraft("c1")).toBe("written before the update");
    expect(drafts.readReply<{ id: string }>("c1")?.id).toBe("m1");
    expect(drafts.readDraft("c2")).toBe("newer text");
    expect(sessionStorage.getItem("clubroom.draft.c1")).toBeNull();      // moved, not left behind
    signedIn.setSignedInAs(undefined);
  });
});
