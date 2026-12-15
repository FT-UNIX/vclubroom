import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearPushTag, useClearPushTag } from "./useClearPushTag";

describe("useClearPushTag (PN-1, #1378)", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("asks the service worker to clear the page's push, and again when the tab comes back", async () => {
    const postMessage = vi.fn();
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: { ready: Promise.resolve({ active: { postMessage } }) } });
    renderHook(() => useClearPushTag("post:p1"));
    await vi.waitFor(() => expect(postMessage).toHaveBeenCalledWith({ type: "clubroom:clear", tag: "post:p1" }));
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(postMessage).toHaveBeenCalledTimes(2));
    Reflect.deleteProperty(navigator, "serviceWorker");
  });

  it("clears every friend push at once by their shared start (NM-7: one tag per person)", async () => {
    const postMessage = vi.fn();
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: { ready: Promise.resolve({ active: { postMessage } }) } });
    renderHook(() => useClearPushTag("friend", { prefix: true }));
    await vi.waitFor(() => expect(postMessage).toHaveBeenCalledWith({ type: "clubroom:clear", tag: "friend", prefix: true }));
    Reflect.deleteProperty(navigator, "serviceWorker");
  });

  it("clears one notice's own push when it's opened (n:{id})", async () => {
    const postMessage = vi.fn();
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: { ready: Promise.resolve({ active: { postMessage } }) } });
    clearPushTag("n:abc");
    await vi.waitFor(() => expect(postMessage).toHaveBeenCalledWith({ type: "clubroom:clear", tag: "n:abc" }));
    Reflect.deleteProperty(navigator, "serviceWorker");
  });

  it("does nothing without a tag or a service worker", () => {
    expect(() => renderHook(() => useClearPushTag(undefined))).not.toThrow();
    expect(() => renderHook(() => useClearPushTag("friend", { prefix: true }))).not.toThrow();
  });
});
