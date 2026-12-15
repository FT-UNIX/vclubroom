import { Component, type ComponentType, lazy, type ReactNode, Suspense, useEffect, useState } from "react";
import { isLoadFailure, sayLoadFailed } from "./deferredBoundary";

/** A dialog's part that didn't load: tell the dialog, and render nothing in its place (F1556-1). */
class LoadFailed extends Component<{ onFailed: (error: unknown) => void; children: ReactNode }, { error: unknown }> {
  state: { error: unknown } = { error: null };
  static getDerivedStateFromError(error: unknown) { return { error }; }
  componentDidCatch(error: unknown) { if (isLoadFailure(error)) this.props.onFailed(error); }
  render() {
    if (this.state.error === null) return this.props.children;
    if (!isLoadFailure(this.state.error)) throw this.state.error;   // a bug, not a load: the page's error boundary's
    return null;
  }
}

/**
 * #1556: a dialog that opens only on a press, loaded on demand and not with the page. `preload` goes on its trigger's
 * pointerenter and focus, so the first press rarely waits; `useLoading(open)` is true while an open one is still
 * loading, for the trigger's busy state. Once opened it stays mounted, so closing still animates; focus moves inside
 * when it mounts, and the caller's onClose puts it back on the trigger.
 *
 * F1556-1: a chunk that doesn't load never takes the page down: the dialog closes through its onClose and the next open
 * tries a fresh load. HR-1: after a deploy (a stale chunk) the update bar offers the reload, with no toast; offline or
 * any other failure, a toast says so (sayLoadFailed).
 */
export function lazyDialog<P extends { open: boolean; onClose: () => void }>(load: () => Promise<ComponentType<P>>) {
  let loading: Promise<ComponentType<P>> | undefined;
  let loaded = false;
  const listeners = new Set<() => void>();
  const changed = () => listeners.forEach((listener) => listener());
  const preload = () => {
    loading ??= load().then((component) => {
      loaded = true;
      changed();
      return component;
    }, (error: unknown) => {
      loading = undefined;                                  // the next try loads again
      changed();
      throw error;
    });
    return loading;
  };

  const fresh = () => lazy(() => preload().then((component) => ({ default: component })));

  function Dialog(props: P) {
    const [opened, setOpened] = useState(props.open);
    // a fresh lazy() per attempt: React.lazy keeps a rejection, so a reused one would fail every later open too
    const [attempt, setAttempt] = useState(() => ({ n: 0, Lazy: fresh() }));
    const Lazy = attempt.Lazy;
    if (props.open && !opened) setOpened(true);
    if (!opened) return null;
    const failed = (error: unknown) => {
      sayLoadFailed(error);
      setOpened(false);
      setAttempt((was) => ({ n: was.n + 1, Lazy: fresh() }));
      props.onClose();
    };
    return (
      <LoadFailed key={attempt.n} onFailed={failed}>
        <Suspense fallback={null}><Lazy {...props} /></Suspense>
      </LoadFailed>
    );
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
