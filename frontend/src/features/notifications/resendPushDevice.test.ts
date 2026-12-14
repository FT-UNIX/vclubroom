import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { resendPushDevice, resetResendForTests } from "./push";

vi.mock("@/shared/api/client", () => ({ api: { POST: vi.fn(), GET: vi.fn(), DELETE: vi.fn() } }));

const made = { endpoint: "https://push.example/abc", toJSON: () => ({ keys: { p256dh: "p", auth: "a" } }) };
let subscription: typeof made | null = made;

beforeEach(() => {
  resetResendForTests();
  subscription = made;
  vi.stubGlobal("Notification", { permission: "granted" });
  vi.stubGlobal("PushManager", function PushManager() {});
  Object.defineProperty(navigator, "serviceWorker", { configurable: true,
    value: { register: () => Promise.resolve({ pushManager: { getSubscription: () => Promise.resolve(subscription) } }) } });
  vi.mocked(api.POST).mockResolvedValue({ data: { id: "d1" } } as never);
});

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); Reflect.deleteProperty(navigator, "serviceWorker"); });

describe("resendPushDevice (#1423)", () => {
  it("posts this browser's subscription once per load, and never the test push", async () => {
    await resendPushDevice();
    await resendPushDevice();
    expect(api.POST).toHaveBeenCalledTimes(1);
    expect(api.POST).toHaveBeenCalledWith("/api/me/push-subscriptions",
      { body: { endpoint: "https://push.example/abc", keys: { p256dh: "p", auth: "a" } } });
  });

  it("sends nothing without a subscription, or once notifications aren't allowed", async () => {
    subscription = null;
    await resendPushDevice();
    resetResendForTests();
    subscription = made;
    vi.stubGlobal("Notification", { permission: "denied" });
    await resendPushDevice();
    expect(api.POST).not.toHaveBeenCalled();
  });

  it("never throws", async () => {
    vi.mocked(api.POST).mockRejectedValue(new TypeError("offline"));
    await expect(resendPushDevice()).resolves.toBeUndefined();
  });
});
