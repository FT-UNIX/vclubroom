import { QueryClient } from "@tanstack/react-query";
import { waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { followSessionAcrossTabs } from "./sessionTabs";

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
  localStorage.clear();
});

describe("followSessionAcrossTabs (#1083)", () => {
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
});
