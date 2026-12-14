import { act, cleanup, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithRouter } from "@/shared/navigation/testing";
import { PushBridge } from "./PushBridge";

const markRead = vi.hoisted(() => vi.fn());
vi.mock("./api", () => ({ useMarkRead: () => ({ mutate: markRead }), useUnreadCount: () => ({ data: 3 }) }));
const resend = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("./push", () => ({ pushSupported: () => true, serviceWorker: () => Promise.resolve({}), resendPushDevice: resend }));

const worker = new EventTarget();
const setAppBadge = vi.fn(() => Promise.resolve());

beforeEach(() => {
  vi.stubGlobal("Notification", { permission: "granted" });
  Object.defineProperty(navigator, "serviceWorker", { value: worker, configurable: true });
  Object.defineProperty(navigator, "setAppBadge", { value: setAppBadge, configurable: true });
  Object.defineProperty(navigator, "clearAppBadge", { value: vi.fn(() => Promise.resolve()), configurable: true });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("PushBridge", () => {
  it("sends this device's subscription again on load, while notifications are allowed (#1423)", () => {
    renderWithRouter(<PushBridge />, { url: "/clubs" });
    expect(resend).toHaveBeenCalledTimes(1);
  });

  it("goes where a tapped push points and marks it read (the worker can't)", async () => {
    const router = renderWithRouter(<PushBridge />, { url: "/clubs" });
    await act(async () => {
      worker.dispatchEvent(new MessageEvent("message", { data: { type: "clubroom:navigate", to: "/messages/c1", notificationId: "n1" } }));
    });
    expect(router.location().pathname).toBe("/messages/c1");
    expect(markRead).toHaveBeenCalledWith("n1");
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

  it("marks read what a new window was opened for, and takes it out of the address", async () => {
    const router = renderWithRouter(<PushBridge />, { url: "/events/e1?pushRead=n2&tab=info" });
    await waitFor(() => expect(markRead).toHaveBeenCalledWith("n2"));
    await waitFor(() => expect(router.location().search).toBe("?tab=info"));
  });

  it("puts the unread count on the app icon (PU-5)", () => {
    renderWithRouter(<PushBridge />);
    expect(setAppBadge).toHaveBeenCalledWith(3);
  });
});
