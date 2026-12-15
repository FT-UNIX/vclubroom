import { use } from "react";

/**
 * A module loaded on first use, read synchronously once it's there (E43-S15). `use()` suspends only until the first
 * load: later renders get the module at once, so nothing flickers. `preload` warms it (pointing at or focusing a trigger)
 * without waiting.
 */
export function deferredModule<T>(load: () => Promise<T>) {
  let pending: (Promise<T> & { status?: "fulfilled"; value?: T }) | undefined;
  const start = () => {
    if (!pending) {
      const promise: Promise<T> & { status?: "fulfilled"; value?: T } = load().then((loaded) => {
        // #1693: marked as React's use() reads a settled promise, so once loaded it returns at once, never suspending
        promise.status = "fulfilled";
        promise.value = loaded;
        return loaded;
      }, (error: unknown) => {
        pending = undefined;                                      // a failed chunk: the next use tries again
        throw error;
      });
      pending = promise;
    }
    return pending;
  };
  return {
    /** Loads it and waits (unit tests preload what's deferred, so they render as before). */
    load: () => start().then(() => undefined),
    /** Starts the download, if it hasn't started; errors are left to the use that needs it. */
    preload: () => void start().catch(() => {}),
    /**
     * The module, suspending until it's loaded. Call it while rendering. #1693: always through React's use(), on the
     * same promise: a render that suspended here and its retry make the same calls, so React keeps what the first
     * one set (a dialog's open) instead of warning "called use() to suspend … but did not call use() when it finished".
     */
    use: (): T => use(start() as Promise<T>),
  };
}

