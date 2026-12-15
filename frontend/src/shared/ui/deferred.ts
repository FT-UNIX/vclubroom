import { use } from "react";
import { clearPress } from "./lightTrigger";

/**
 * A module loaded on first use, read synchronously once it's there (E43-S15). `use()` suspends only until the first
 * load: later renders get the module at once, so nothing flickers. `preload` warms it (pointing at or focusing a trigger)
 * without waiting.
 */
export function deferredModule<T>(initialLoad: () => Promise<T>) {
  let load = initialLoad;
  let pending: (Promise<T> & { status?: "fulfilled"; value?: T }) | undefined;
  let failed = false;
  const start = () => {
    if (!pending) {
      const promise: Promise<T> & { status?: "fulfilled"; value?: T } = load().then((loaded) => {
        // #1693: marked as React's use() reads a settled promise, so once loaded it returns at once, never suspending
        promise.status = "fulfilled";
        promise.value = loaded;
        clearPress();
        return loaded;
      }, (error: unknown) => {
        // a failed chunk stays failed until someone asks again (forget): React re-renders a part that threw, and a
        // fresh download on each of those renders was a request and a toast per lap (the code review of af076755)
        failed = true;
        throw error;
      });
      pending = promise;
    }
    return pending;
  };
  const forget = () => {
    if (!failed) return;
    pending = undefined;
    failed = false;
  };
  return {
    /** For tests: load it another way from now on, forgetting what was loaded. */
    setLoadForTests: (next: () => Promise<T>) => { load = next; pending = undefined; failed = false; },
    /** Loads it and waits (unit tests preload what's deferred, so they render as before). */
    load: () => start().then(() => undefined),
    /** Starts the download, if it hasn't started (again, after a failure); errors are left to the use that needs it. */
    preload: () => { forget(); void start().catch(() => {}); },
    /** After a failure, the next use downloads afresh: a press or a hover, never a re-render. */
    forget: () => forget(),
    /**
     * The module, suspending until it's loaded. Call it while rendering. #1693: always through React's use(), on the
     * same promise: a render that suspended here and its retry make the same calls, so React keeps what the first
     * one set (a dialog's open) instead of warning "called use() to suspend … but did not call use() when it finished".
     */
    use: (): T => use(start() as Promise<T>),
  };
}

