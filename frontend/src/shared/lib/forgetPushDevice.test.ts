import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { forgetPushDevice } from "./forgetPushDevice";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), DELETE: vi.fn() } }));

const postMessage = vi.fn();

function browserWith(subscription: { unsubscribe: () => Promise<boolean> } | null) {
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: { getRegistration: () => Promise.resolve({ active: { postMessage }, pushManager: { getSubscription: () => Promise.resolve(subscription) } }) },
  });
}

afterEach(() => vi.clearAllMocks());

describe("forgetPushDevice (#541: push belongs to the session)", () => {
  it("removes this device on the server and drops the browser's subscription", async () => {
    const unsubscribe = vi.fn(() => Promise.resolve(true));
    browserWith({ unsubscribe });
    vi.mocked(api.GET).mockResolvedValue({ data: [{ id: "d-other", thisDevice: false }, { id: "d-me", thisDevice: true }] } as never);
    vi.mocked(api.DELETE).mockResolvedValue({} as never);
    await forgetPushDevice();
    expect(api.DELETE).toHaveBeenCalledWith("/api/me/push-subscriptions/{subscriptionId}", { params: { path: { subscriptionId: "d-me" } } });
    expect(unsubscribe).toHaveBeenCalled();
  });

  it("still drops the subscription when the server doesn't answer, and never throws", async () => {
    const unsubscribe = vi.fn(() => Promise.resolve(true));
    browserWith({ unsubscribe });
    vi.mocked(api.GET).mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(forgetPushDevice()).resolves.toBeUndefined();
    expect(unsubscribe).toHaveBeenCalled();
  });

  it("clears the notifications on screen and the app badge, for the next person here (F345-1)", async () => {
    const clearAppBadge = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clearAppBadge", { configurable: true, value: clearAppBadge });
    browserWith(null);
    await forgetPushDevice();
    expect(postMessage).toHaveBeenCalledWith({ type: "clubroom:clear-all" });
    expect(clearAppBadge).toHaveBeenCalled();
  });

  it("does nothing on the server without a subscription", async () => {
    browserWith(null);
    await forgetPushDevice();
    expect(api.GET).not.toHaveBeenCalled();
  });
});
