import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithRouter } from "@/shared/navigation/testing";
import { PushBridge } from "./PushBridge";

vi.mock("./api", () => ({ useUnreadCount: () => ({ data: 3 }) }));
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

  it("puts the unread count on the app icon (PU-5)", () => {
    renderWithRouter(<PushBridge />);
    expect(setAppBadge).toHaveBeenCalledWith(3);
  });
});
