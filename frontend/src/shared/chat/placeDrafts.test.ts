import { afterEach, describe, expect, it } from "vitest";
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
});
