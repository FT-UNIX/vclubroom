import { type ComponentType, lazy, Suspense, useEffect, useState } from "react";

/**
 * #1556: a dialog that opens only on a press, loaded on demand and not with the page. `preload` goes on its trigger's
 * pointerenter and focus, so the first press rarely waits; `useLoading(open)` is true while an open one is still
 * loading, for the trigger's busy state. Once opened it stays mounted, so closing still animates; focus moves inside
 * when it mounts, and back to the trigger on close, as for any dialog.
 */
export function lazyDialog<P extends { open: boolean }>(load: () => Promise<ComponentType<P>>) {
  let loading: Promise<ComponentType<P>> | undefined;
  let loaded = false;
  const listeners = new Set<() => void>();
  const preload = () => {
    loading ??= load().then((component) => {
      loaded = true;
      listeners.forEach((listener) => listener());
      return component;
    }, (error: unknown) => {
      loading = undefined;                                  // a failed load (offline, a deploy) tries again next time
      throw error;
    });
    return loading;
  };
  const Lazy = lazy(() => preload().then((component) => ({ default: component })));

  function Dialog(props: P) {
    const [opened, setOpened] = useState(props.open);
    if (props.open && !opened) setOpened(true);
    if (!opened) return null;
    return <Suspense fallback={null}><Lazy {...props} /></Suspense>;
  }

  function useLoading(open: boolean): boolean {
    const [, rerender] = useState(0);
    useEffect(() => {
      const listener = () => rerender((n) => n + 1);
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    }, []);
    return open && !loaded;
  }

  return { Dialog, preload, useLoading };
}
