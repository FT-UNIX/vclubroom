import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readPerson, setPerson, writePerson } from "@/shared/lib/personStorage";
import { signedInAs } from "@/shared/lib/signedInAs";
import { endSessionHere, watchSessionEnd } from "./sessionEnd";

/** A BroadcastChannel shared by every "tab" of the test. */
class Channel {
  static all = new Set<Channel>();
  onmessage: ((event: MessageEvent) => void) | null = null;
  constructor() { Channel.all.add(this); }
  postMessage(data: unknown) { Channel.all.forEach((other) => { if (other !== this) other.onmessage?.({ data } as MessageEvent); }); }
  close() { Channel.all.delete(this); }
}

const replace = vi.fn();
beforeEach(() => {
  vi.stubGlobal("BroadcastChannel", Channel);
  vi.stubGlobal("location", { ...window.location, replace });
});
afterEach(() => { vi.unstubAllGlobals(); replace.mockClear(); Channel.all.clear(); });

describe("ending a session (SD-3, #1188)", () => {
  it("logs out every tab of the browser, wiping the person's storage, with a full load of Log in", () => {
    const stop = watchSessionEnd(() => Promise.resolve(true));     // the other tab
    setPerson("ana");
    writePerson("session", "draft.c1", "x");
    endSessionHere(true);
    expect(replace).toHaveBeenCalledTimes(2);                      // this tab, and the other one
    expect(replace).toHaveBeenCalledWith("/login?loggedOut=42");
    expect(sessionStorage.getItem("clubroom:u:ana:draft.c1")).toBe("x");   // U-142 A: drafts stay until U-190 says otherwise
    stop();
  });

  it("wipes the person's keys and who is signed in, then still reaches Log in (#369 review)", () => {
    setPerson("ana");
    writePerson("local", "recent-emoji", "{}");
    endSessionHere(false);
    expect(localStorage.getItem("clubroom:u:ana:recent-emoji")).toBeNull();
    expect(signedInAs()).toBeNull();
    expect(readPerson("local", "recent-emoji")).toBeNull();
    expect(replace).toHaveBeenCalledWith("/login?loggedOut=1");       // the wipe never stops the redirect
  });

  it("checks the session when Back restores a page, and leaves only if it ended", async () => {
    const stillLoggedIn = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const stop = watchSessionEnd(stillLoggedIn);
    const restored = () => window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    restored();
    await vi.waitFor(() => expect(stillLoggedIn).toHaveBeenCalledOnce());
    expect(replace).not.toHaveBeenCalled();
    restored();
    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith("/login?loggedOut=1"));
    stop();
  });
});
