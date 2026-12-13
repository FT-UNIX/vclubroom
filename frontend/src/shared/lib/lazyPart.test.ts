import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lazyPart, partFailedText } from "./lazyPart";

const reload = vi.fn();
let online = true;

beforeEach(() => {
  online = true;
  sessionStorage.clear();
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  Object.defineProperty(window, "location", { configurable: true, value: { ...window.location, reload } });
});
afterEach(() => vi.restoreAllMocks());

describe("lazyPart (F465-2)", () => {
  it("tries once more online, and the second try's success is kept", async () => {
    const load = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValue("room");
    const part = lazyPart(load);
    await expect(part.load()).resolves.toBe("room");
    expect(load).toHaveBeenCalledTimes(2);
    expect(part.loaded()).toBe("room");
    expect(reload).not.toHaveBeenCalled();
  });

  it("reloads once when the retry fails too (a tab older than the deploy), never twice", async () => {
    const part = lazyPart(vi.fn().mockRejectedValue(new TypeError("404")));
    await expect(part.load()).rejects.toThrow("404");
    await expect(part.load()).rejects.toThrow("404");                       // the next use tries again
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("offline, fails at once without reloading, and says so", async () => {
    online = false;
    const load = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(lazyPart(load).load()).rejects.toThrow();
    expect(load).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
    expect(partFailedText()).toBe("You're offline. Try again when you're back.");
    online = true;
    expect(partFailedText()).toBe("Couldn't open this. Check your connection and try again.");
  });

  it("a load that works clears the reload mark, so a later deploy can reload again", async () => {
    sessionStorage.setItem("clubroom:chunk-reload", "1");
    await lazyPart(() => Promise.resolve(1)).load();
    expect(sessionStorage.getItem("clubroom:chunk-reload")).toBeNull();
  });
});
