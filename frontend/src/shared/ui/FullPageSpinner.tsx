import { useEffect, useState } from "react";
import { useOnline } from "@/shared/lib/useOnline";
import { Button } from "./button";
import { Duck } from "./Duck";
import { OfflinePage } from "./OfflinePage";

/** EF-2 (shared-patterns): when a load starts reading as slow. */
export const SLOW_MS = 10_000;

/** PT-9: "This is taking longer than usual." with Try again, shared by every loading state that waits long. */
export function SlowLine({ onRetry }: { onRetry: () => void }) {
  return (
    <>
      <span className="text-sm text-muted-foreground">This is taking longer than usual.</span>
      <Button variant="outline" size="sm" onClick={onRetry}>Try again</Button>
    </>
  );
}

/** True once a load has taken SLOW_MS. */
export function useSlow(): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(id);
  }, []);
  return slow;
}

/**
 * Shown while a page or the current user is loading: the duck hops (stepped, still under reduced motion, R8I-9). EF-2:
 * after 10 s it adds "This is taking longer than usual." with Try again. RL-2 (PT-9): a load still coming is never
 * called failed (a slow first visit kept restarting its download); it's an error only when it really fails (the
 * page's error state), and offline it says so at once. Try again is the page's own refetch when it passes one,
 * otherwise a reload.
 */
export function FullPageSpinner({ onRetry }: { onRetry?: () => unknown } = {}) {
  const slow = useSlow();
  const online = useOnline();
  const retry = () => { if (onRetry) void onRetry(); else window.location.reload(); };
  // once offline, the offline page stays until its own retry (a second after the connection is back) has run
  const [offlineShown, setOfflineShown] = useState(false);
  if (!online && !offlineShown) setOfflineShown(true);
  if (offlineShown) return <OfflinePage onRetry={() => { setOfflineShown(false); retry(); }} />;
  return (
    <div className="flex min-h-[50vh] flex-col items-center justify-center gap-2" role="status">
      <Duck pose="idle" size={60} className="animate-bounce [animation-timing-function:steps(4,end)] motion-reduce:animate-none" />
      <span className="font-mono text-xs text-muted-foreground">Loading…</span>
      {slow && <SlowLine onRetry={retry} />}
    </div>
  );
}

/** W-3 (PT-9): a loading state's slow line on its own, as a polite status, from 10 s (the Next app's loading pages). */
export function SlowNotice({ onRetry = () => window.location.reload() }: { onRetry?: () => void }) {
  const slow = useSlow();
  return (
    <div role="status" className="flex flex-col items-center gap-2 py-4 empty:hidden">
      {slow && <SlowLine onRetry={onRetry} />}
    </div>
  );
}
