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
});
