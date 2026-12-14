import { afterEach, describe, expect, it } from "vitest";
import { readPerson, setPerson, wipePeople, writePerson } from "./personStorage";

afterEach(() => { localStorage.clear(); sessionStorage.clear(); });

describe("person-scoped storage (SD-3, SD-4, #1188)", () => {
  it("keeps each person's keys apart, and keeps nothing for nobody", () => {
    setPerson("ana");
    writePerson("session", "draft.c1", "half a thought");
    expect(sessionStorage.getItem("clubroom:u:ana:draft.c1")).toBe("half a thought");
    setPerson("rui");
    expect(readPerson("session", "draft.c1")).toBeNull();          // never someone else's draft
    setPerson(null);
    writePerson("local", "recent-emoji", "{}");
    expect(localStorage.length).toBe(0);
  });

  it("wipes every person's keys and the old unscoped ones on logout, and keeps device choices", () => {
    setPerson("ana");
    writePerson("local", "recent-emoji", "{}");
    writePerson("session", "draft.c1", "x");
    localStorage.setItem("clubroom:recent-emoji:club-1", "[]");
    sessionStorage.setItem("clubroom.draft.c2", "old");
    localStorage.setItem("calendar-view", "month");
    wipePeople();
    expect(Object.keys(localStorage)).toEqual(["calendar-view"]);
    // U-142 A: the person's draft stays (only for them), the old unscoped one goes
    expect(Object.keys(sessionStorage)).toEqual(["clubroom:u:ana:draft.c1"]);
    wipePeople({ drafts: true });                                    // if U-190 says Log out clears them
    expect(sessionStorage.length).toBe(0);
    expect(readPerson("local", "recent-emoji")).toBeNull();         // and nobody is logged in any more
  });
});
