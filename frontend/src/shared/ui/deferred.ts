import { use } from "react";

/**
 * A module loaded on first use, read synchronously once it's there (E43-S15). `use()` suspends only until the first
 * load: later renders get the module at once, so nothing flickers. `preload` warms it (pointing at or focusing a trigger)
 * without waiting.
 */
export function deferredModule<T>(load: () => Promise<T>) {
  let value: T | undefined;
  let pending: Promise<T> | undefined;
  const start = () => (pending ??= load().then((loaded) => (value = loaded), (error: unknown) => {
    pending = undefined;                                          // a failed chunk: the next use tries again
    throw error;
  }));
  return {
    /** Loads it and waits (unit tests preload what's deferred, so they render as before). */
    load: () => start().then(() => undefined),
    /** Starts the download, if it hasn't started; errors are left to the use that needs it. */
    preload: () => void start().catch(() => {}),
    /** The module, suspending until it's loaded. Call it while rendering. */
    use: (): T => value ?? use(start()),
  };
}

