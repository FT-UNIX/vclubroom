import { QueryClient } from "@tanstack/react-query";
import { waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { holdSend } from "./heldSends";
import { followSessionAcrossTabs, markLeavingHere, resetLeavingHereForTests, tagOf } from "./sessionTabs";
import { clearSessionEnded, isSessionEnded, markSessionEnded } from "./sessionEnded";
import { LOGGED_OUT_ELSEWHERE, signedInAs } from "./signedInAs";

const stops: (() => void)[] = [];

/** A tab: its own query client, logged in as `id` (null: nobody), following the session. */
function tab(id: string | null) {
  const client = new QueryClient();
  client.setQueryData(["me"], id ? { id, login: id } : null);
  client.setQueryData(["conversations"], [{ id: "dm-1" }]);
  const reload = vi.fn();
  stops.push(followSessionAcrossTabs(client, reload));
  return { client, reload };
}

/** Each tab announces who it is when it starts; those arrive asynchronously, so let them land before acting. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 50));

afterEach(() => {
  stops.splice(0).forEach((stop) => stop());
  resetLeavingHereForTests();
  localStorage.clear();
  sessionStorage.clear();
});

describe("followSessionAcrossTabs (#1083)", () => {
  it("never reloads a tab over a logout's own message on the channel, only on a person's (#1897)", async () => {
    const a = tab("ada");
    const b = tab("ada");
    await settled();
    const logout = new BroadcastChannel("clubroom-session");                     // sessionEnd.ts's endSessionHere
    logout.postMessage({ type: "logged-out", usedFortyTwo: false });
    logout.close();
    await settled();
    expect(a.reload).not.toHaveBeenCalled();                                     // it read as "someone else" before
    expect(b.reload).not.toHaveBeenCalled();
  });

  it("a tab logging out by itself never reloads, whatever it hears, so Log in's \"You've logged out.\" shows (#1897)", async () => {
    const a = tab("ada");
    await settled();
    markLeavingHere();                                                           // endSessionHere, first thing
    a.client.setQueryData(["me"], null);
    const other = new BroadcastChannel("clubroom-session");
    other.postMessage(tagOf("bea"));                                             // even someone else, meanwhile
    other.close();
    await settled();
    expect(a.reload).not.toHaveBeenCalled();
  });

  it("reloads the other tabs, emptied, when one logs out, and leaves the one that did alone", async () => {
    const a = tab("ada");
    const b = tab("ada");
    await settled();

    a.client.setQueryData(["me"], null);                         // logged out in tab A

    await waitFor(() => expect(b.reload).toHaveBeenCalledTimes(1));
    expect(b.client.getQueryData(["conversations"])).toBeUndefined();
    expect(a.reload).not.toHaveBeenCalled();
  });

  it("reloads a tab still showing someone else when another person logs in", async () => {
    const stale = tab("ada");
    const login = tab(null);
    await settled();

    login.client.setQueryData(["me"], { id: "bob", login: "bob" });

    await waitFor(() => expect(stale.reload).toHaveBeenCalledTimes(1));
    expect(login.reload).not.toHaveBeenCalled();
  });

  it("empties and reloads a tab whose own session turns into another person underneath", () => {
    const a = tab("ada");

    a.client.setQueryData(["me"], { id: "bob", login: "bob" });   // /api/me answered with someone else

    expect(a.reload).toHaveBeenCalledTimes(1);
    expect(a.client.getQueryData(["conversations"])).toBeUndefined();
  });

  it("drops what's held behind an Undo before it empties and reloads (#1398)", async () => {
    const a = tab("ada");
    const b = tab("ada");
    await settled();
    const order: string[] = [];
    holdSend(() => order.push("dropped"));
    b.reload.mockImplementation(() => order.push("reloaded"));

    a.client.setQueryData(["me"], null);                         // logged out in tab A (a tab of nobody says so as it starts)

    await waitFor(() => expect(order).toEqual(["dropped", "reloaded"]));
  });

  it("carries on, page and typing as they were, when the same person logs in again in another tab (EF-1c, #1582)", async () => {
    const a = tab("ada");
    await settled();
    markSessionEnded();
    window.dispatchEvent(new StorageEvent("storage", { key: "clubroom-session", newValue: JSON.stringify({ who: tagOf("ada"), at: 2 }) }));
    expect(isSessionEnded()).toBe(false);
    expect(a.reload).not.toHaveBeenCalled();
    clearSessionEnded();
  });

  it("changes nothing when the same person's details change", async () => {
    const a = tab("ada");
    const b = tab("ada");

    a.client.setQueryData(["me"], { id: "ada", login: "ada", displayName: "Ada L." });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(a.reload).not.toHaveBeenCalled();
    expect(b.reload).not.toHaveBeenCalled();
  });

  it("hears another tab through the storage event too, where there is no BroadcastChannel", () => {
    const a = tab("ada");

    window.dispatchEvent(new StorageEvent("storage", { key: "clubroom-session", newValue: JSON.stringify({ who: null, at: 1 }) }));

    expect(a.reload).toHaveBeenCalledTimes(1);
  });

  it("tells the others a tag of the person, never their id, and keeps who it is for drafts (F408-4, F408-1)", async () => {
    tab("ada-uuid");
    await settled();
    const stored = localStorage.getItem("clubroom-session") ?? "";
    expect(stored).not.toContain("ada-uuid");
    expect(JSON.parse(stored).who).toBe(tagOf("ada-uuid"));
    expect(tagOf("ada-uuid")).toBe(tagOf("ada-uuid"));
    expect(tagOf("bob-uuid")).not.toBe(tagOf("ada-uuid"));
    expect(signedInAs()).toBe("ada-uuid");
  });

  it("leaves a note for the login page when another tab logged out, and none for its own logout (F408-3)", async () => {
    const a = tab("ada");
    const b = tab("ada");
    await settled();

    a.client.setQueryData(["me"], null);

    await waitFor(() => expect(b.reload).toHaveBeenCalledTimes(1));
    expect(sessionStorage.getItem(LOGGED_OUT_ELSEWHERE)).toBe("1");   // the tabs share this test's sessionStorage
    sessionStorage.clear();
    const c = tab("ada");
    c.client.setQueryData(["me"], null);                                  // its own logout
    expect(sessionStorage.getItem(LOGGED_OUT_ELSEWHERE)).toBeNull();
  });

  it("catches up when it shows again, having missed the news while frozen or in the back-forward cache (F408-2)", () => {
    const a = tab("ada");
    localStorage.setItem("clubroom-session", JSON.stringify({ who: tagOf("bob"), at: 2 }));   // said while it slept

    window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));

    expect(a.reload).toHaveBeenCalledTimes(1);
  });

  it("asks the server again when it becomes visible, though nothing was said meanwhile (F408-2)", () => {
    const a = tab("ada");
    localStorage.setItem("clubroom-session", JSON.stringify({ who: tagOf("ada"), at: 3 }));
    const refetch = vi.spyOn(a.client, "invalidateQueries");

    document.dispatchEvent(new Event("visibilitychange"));                // jsdom: visibilityState is "visible"

    expect(a.reload).not.toHaveBeenCalled();
    expect(refetch).toHaveBeenCalledWith({ queryKey: ["me"], exact: true });
  });
});

