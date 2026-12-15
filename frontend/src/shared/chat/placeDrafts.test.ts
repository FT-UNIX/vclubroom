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

  it("rewrites a reply draft saved whole before #1436 to its message's id, once, at the first read", async () => {
    sessionStorage.setItem("clubroom:u:ada:reply.c7", JSON.stringify({ id: 12, body: "secret", author: { displayName: "Bea" } }));
    sessionStorage.setItem("clubroom:u:ada:reply.c8", "not json");
    vi.resetModules();
    const fresh = await import("./placeDrafts");
    const signed = await import("@/shared/lib/signedInAs");
    signed.setSignedInAs("cy");                                  // anyone's first read sweeps the whole tab
    fresh.readDraft("c1");
    expect(sessionStorage.getItem("clubroom:u:ada:reply.c7")).toBe("12");
    expect(sessionStorage.getItem("clubroom:u:ada:reply.c8")).toBeNull();
    signed.setSignedInAs(undefined);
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
    sessionStorage.setItem("clubroom.reply.c1", JSON.stringify({ id: 7, body: "someone else's words" }));
    sessionStorage.setItem("clubroom.draft.c2", "older text");

    signedIn.setSignedInAs(undefined);
    expect(drafts.readDraft("c1")).toBe("");             // who's logged in isn't known yet: nothing is touched
    expect(sessionStorage.getItem("clubroom.draft.c1")).toBe("written before the update");

    signedIn.setSignedInAs("ada");
    sessionStorage.setItem("clubroom:u:ada:draft.c2", "newer text");     // a newer draft of hers wins
    expect(drafts.readDraft("c1")).toBe("written before the update");
    expect(drafts.readReply("c1")).toBe(7);
    expect(sessionStorage.getItem("clubroom:u:ada:reply.c1")).toBe("7");   // #1436: only the id stays, not their words
    expect(drafts.readDraft("c2")).toBe("newer text");
    expect(sessionStorage.getItem("clubroom.draft.c1")).toBeNull();      // moved, not left behind
    signedIn.setSignedInAs(undefined);
  });
});
