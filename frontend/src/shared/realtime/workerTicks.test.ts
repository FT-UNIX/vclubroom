import { afterEach, describe, expect, it, vi } from "vitest";
import { forgetWorkerTicks, WORKER_PROBE_MS, workerTicks } from "./workerTicks";

/** A Worker that answers, refuses (as a content security policy does), or says nothing. */
function fakeWorker(behaviour: "answers" | "refused" | "silent" | "throws") {
  return class {
    onmessage: (() => void) | null = null;
    onerror: ((event: { preventDefault: () => void }) => void) | null = null;
    terminate = vi.fn();
    constructor() {
      if (behaviour === "throws") throw new DOMException("refused", "SecurityError");
      if (behaviour === "answers") setTimeout(() => this.onmessage?.(), 0);
      if (behaviour === "refused") setTimeout(() => this.onerror?.({ preventDefault: () => {} }), 0);
    }
  };
}

afterEach(() => {
  forgetWorkerTicks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("workerTicks (#1740)", () => {
  it("is yes when a blob Worker starts and answers", async () => {
    vi.stubGlobal("Worker", fakeWorker("answers"));
    await expect(workerTicks()).resolves.toBe(true);
  });

  it("is no when the policy refuses the Worker, whether it says so by an error or by throwing", async () => {
    vi.stubGlobal("Worker", fakeWorker("refused"));
    await expect(workerTicks()).resolves.toBe(false);
    forgetWorkerTicks();
    vi.stubGlobal("Worker", fakeWorker("throws"));
    await expect(workerTicks()).resolves.toBe(false);
  });

  it("is no when the Worker never answers, after 2 s", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("Worker", fakeWorker("silent"));
    const asked = workerTicks();
    await vi.advanceTimersByTimeAsync(WORKER_PROBE_MS);
    await expect(asked).resolves.toBe(false);
  });

  it("is no without Workers at all, and asks only once a page", async () => {
    vi.stubGlobal("Worker", undefined);
    await expect(workerTicks()).resolves.toBe(false);
    vi.stubGlobal("Worker", fakeWorker("answers"));
    await expect(workerTicks()).resolves.toBe(false);                // the first answer stands
  });
});
