import { Component, type ComponentType, lazy, type ReactNode, Suspense, useEffect, useState } from "react";
import { noteStaleCode, whyLoadFailed } from "@/shared/lib/appUpdate";
import { isLoadFailure } from "@/shared/lib/loadFailure";

/**
 * LZ-3, LZ-4, LZ-6 (#1697): a part whose code didn't load shows `failed` (nothing, by default) instead of taking the
 * page or the app down. After a deploy (a stale file) the update bar offers the reload. Anything else thrown (a bug
 * while rendering) goes on to the page's error boundary, as before.
 */
class LoadFailed extends Component<{ failed: (error: unknown) => ReactNode; children: ReactNode }, { error: unknown }> {
  state: { error: unknown } = { error: null };
  static getDerivedStateFromError(error: unknown) { return { error }; }
  componentDidCatch(error: unknown) {
    if (!isLoadFailure(error)) return;
    void whyLoadFailed(error).then((why) => { if (why === "stale") noteStaleCode(); });
  }
  render() {
    if (this.state.error === null) return this.props.children;
    if (!isLoadFailure(this.state.error)) throw this.state.error;
    return this.props.failed(this.state.error);
  }
}

/** What a caller passes along with the part's own props. */
export type OnDemandProps = {
  /** While it loads. */
  loading?: ReactNode;
  /** When it couldn't load; `retry` loads it again; `error` says why (offline, a deploy). Nothing, if left out. */
  failed?: (retry: () => void, error: unknown) => ReactNode;
};

/**
 * A component loaded on first render, like React.lazy, shared by every place it shows (one load, no flash once it's
 * here). React.lazy keeps a rejection for good, so a failed load starts a fresh one for the next mount or Try again.
 */
export function onDemand<P extends object>(load: () => Promise<ComponentType<P>>) {
  let generation = 0;
  // the moment a load fails, the next one is ready: a later mount or Try again never meets the kept rejection
  const fresh = (): ComponentType<P> => {
    const mine = generation;
    return lazy(() => load().then((component) => ({ default: component }), (error: unknown) => {
      if (mine === generation) { generation += 1; current = fresh(); }
      throw error;
    })) as unknown as ComponentType<P>;
  };
  let current = fresh();
  function Part(all: P & OnDemandProps) {
    const { loading = null, failed, ...props } = all;
    const [seen, setSeen] = useState(generation);
    const Lazy = current;
    return (
      <LoadFailed key={seen} failed={(error) => failed?.(() => setSeen(generation), error) ?? null}>
        <Suspense fallback={loading}><Lazy {...(props as unknown as P)} /></Suspense>
      </LoadFailed>
    );
  }
  return Part;
}

/**
 * A `failed` for a part the app runs without (#1753): nothing shows meanwhile, and it loads again once the device is
 * back online. Offline, the part's file can't come; the page goes on without it.
 */
export function retryWhenOnline(retry: () => void): ReactNode {
  return <RetryWhenOnline retry={retry} />;
}

function RetryWhenOnline({ retry }: { retry: () => void }) {
  useEffect(() => {
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [retry]);
  return null;
}
