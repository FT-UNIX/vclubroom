import { afterEach, describe, expect, it } from "vitest";
import { dropDrafts, noteSessionPerson, readDraft, readReply, resetDraftsForTests, writeDraft, writeReply } from "./placeDrafts";

afterEach(() => { sessionStorage.clear(); resetDraftsForTests(); });

describe("place drafts by person (SO-1, #1359)", () => {
  it("keeps each person's draft and reply under their own key", () => {
    writeDraft("ana", "c1", "half a thought");
    writeReply("ana", "c1", { id: 7 });
    expect(sessionStorage.getItem("clubroom:u:ana:draft.c1")).toBe("half a thought");
    expect(readDraft("ana", "c1")).toBe("half a thought");
    expect(readReply("ana", "c1")).toEqual({ id: 7 });
    expect(readDraft("bea", "c1")).toBe("");                      // the next person in the tab sees nothing
    expect(readReply("bea", "c1")).toBeNull();
    expect(readDraft(undefined, "c1")).toBe("");                  // nobody: nothing kept
  });

  it("moves the old keys once to the person the page loaded as", () => {
    sessionStorage.setItem("clubroom.draft.c1", "before the deploy");
    sessionStorage.setItem("clubroom.reply.c1", JSON.stringify({ id: 3 }));
    noteSessionPerson("ana");
    expect(readDraft("ana", "c1")).toBe("before the deploy");
    expect(readReply("ana", "c1")).toEqual({ id: 3 });
    expect(sessionStorage.getItem("clubroom.draft.c1")).toBeNull();
    expect(sessionStorage.getItem("clubroom.reply.c1")).toBeNull();
  });

  it("drops the old keys when the page loaded logged out or as someone else, since they may not be theirs", () => {
    sessionStorage.setItem("clubroom.draft.c1", "someone's");
    noteSessionPerson(null);                                      // loaded logged out, then bea logged in
    expect(readDraft("bea", "c1")).toBe("");
    expect(sessionStorage.getItem("clubroom.draft.c1")).toBeNull();

    resetDraftsForTests();
    sessionStorage.setItem("clubroom.draft.c2", "ana's");
    noteSessionPerson("ana");
    expect(readDraft("bea", "c2")).toBe("");
    expect(sessionStorage.getItem("clubroom:u:bea:draft.c2")).toBeNull();
  });

  it("logging out leaves no drafts in the tab", () => {
    writeDraft("ana", "c1", "private");
    sessionStorage.setItem("clubroom.draft.c9", "old");
    sessionStorage.setItem("clubroom:theme", "dark");
    dropDrafts();
    expect(readDraft("ana", "c1")).toBe("");
    expect(sessionStorage.getItem("clubroom.draft.c9")).toBeNull();
    expect(sessionStorage.getItem("clubroom:theme")).toBe("dark");  // only drafts go
  });
});
