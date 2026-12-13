import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { noteStaleCode } from "./appUpdate";
import { lazyPart, partFailedText, StaleCode } from "./lazyPart";

vi.mock("./appUpdate", () => ({ noteStaleCode: vi.fn() }));

let online = true;
const reload = vi.fn();

beforeEach(() => {
  online = true;
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  Object.defineProperty(window, "location", { configurable: true, value: { ...window.location, reload } });
});
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); vi.useRealTimers(); });

describe("lazyPart (F465-2, F481)", () => {
  it("tries once more online, and the second try's success is kept", async () => {
    const load = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValue("room");
    const part = lazyPart(load);
    await expect(part.load()).resolves.toBe("room");
    expect(load).toHaveBeenCalledTimes(2);
    expect(part.loaded()).toBe("room");
    expect(noteStaleCode).not.toHaveBeenCalled();
  });

  it("raises the update bar when the retry fails too (a tab older than the deploy), and never reloads by itself", async () => {
    const part = lazyPart(vi.fn().mockRejectedValue(new TypeError("404")));
    await expect(part.load()).rejects.toBeInstanceOf(StaleCode);
    await expect(part.load()).rejects.toBeInstanceOf(StaleCode);             // the next use tries again
    expect(noteStaleCode).toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it("offline, fails at once, without the update bar, and says so", async () => {
    online = false;
    const load = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(lazyPart(load).load()).rejects.toBeInstanceOf(TypeError);
    expect(load).toHaveBeenCalledTimes(1);
    expect(noteStaleCode).not.toHaveBeenCalled();
    expect(partFailedText()).toBe("You're offline. Try again when you're back.");
    online = true;
    expect(partFailedText()).toBe("Couldn't open this. Check your connection and try again.");
  });

  it("a preload tries once, quietly: no update bar, no reload, and a pause before it tries again (F481-1)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const load = vi.fn().mockRejectedValue(new TypeError("404"));
    const part = lazyPart(load);
    part.preload();
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    part.preload();                                                           // pointing around right after
    expect(load).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 11_000);
    part.preload();
    expect(load).toHaveBeenCalledTimes(2);
    expect(noteStaleCode).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });
});
