import { describe, expect, it, vi } from "vitest";
import { clearAllPushes } from "./clearAllPushes";

describe("clearAllPushes (PE-2)", () => {
  it("asks the service worker to clear everything shown", async () => {
    const postMessage = vi.fn();
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: { getRegistration: () => Promise.resolve({ active: { postMessage } }) } });
    clearAllPushes();
    await vi.waitFor(() => expect(postMessage).toHaveBeenCalledWith({ type: "clubroom:clear-all" }));
    Reflect.deleteProperty(navigator, "serviceWorker");
  });
});
