import { act, cleanup, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithRouter } from "@/shared/navigation/testing";
import { PushBridge } from "./LazyPushBridge";

const markRead = vi.hoisted(() => vi.fn());
vi.mock("./api", () => ({ useMarkRead: () => ({ mutate: markRead }) }));
// F531: none of this waits for the deferred bridge, which these tests never let load
const bridgeLoaded = vi.hoisted(() => vi.fn());
vi.mock("./PushBridge", () => ({ PushBridge: () => { bridgeLoaded(); return null; } }));

const worker = new EventTarget();

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  Object.defineProperty(navigator, "serviceWorker", { value: worker, configurable: true });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("push taps, before the bridge has loaded (F531)", () => {
  it("goes where a tapped push points and marks it read (F531-1)", async () => {
    const router = renderWithRouter(<PushBridge />, { url: "/clubs" });
    await act(async () => {
      worker.dispatchEvent(new MessageEvent("message", { data: { type: "clubroom:navigate", to: "/messages/c1", notificationId: "n1" } }));
    });
    expect(router.location().pathname).toBe("/messages/c1");
    expect(markRead).toHaveBeenCalledWith("n1");
    expect(bridgeLoaded).not.toHaveBeenCalled();
  });

  it("ignores anything but a path of ours", async () => {
    const router = renderWithRouter(<PushBridge />, { url: "/clubs" });
    await act(async () => {
      worker.dispatchEvent(new MessageEvent("message", { data: { type: "clubroom:navigate", to: "https://evil.example/" } }));
      worker.dispatchEvent(new MessageEvent("message", { data: { type: "clubroom:navigate", to: "//evil.example/" } }));
      worker.dispatchEvent(new MessageEvent("message", { data: { type: "clubroom:navigate", to: "/\t/evil.example/" } }));
    });
    expect(router.location().pathname).toBe("/clubs");
    expect(markRead).not.toHaveBeenCalled();
  });

  it("marks read what a new window was opened for, and takes it out of the address at once (F531-2, NT-10)", async () => {
    const router = renderWithRouter(<PushBridge />, { url: "/events/e1?pushRead=n2&tab=info" });
    await waitFor(() => expect(markRead).toHaveBeenCalledWith("n2"));
    await waitFor(() => expect(router.location().search).toBe("?tab=info"));
    expect(bridgeLoaded).not.toHaveBeenCalled();
  });

  it("notes this device's first visit at once, so its first session gets no offers (F531-3, PU-1)", () => {
    renderWithRouter(<PushBridge />, { url: "/" });
    expect(localStorage.getItem("clubroom.firstSeen")).not.toBeNull();
    expect(sessionStorage.getItem("clubroom.firstSession")).toBe("1");
    expect(bridgeLoaded).not.toHaveBeenCalled();
  });
});
