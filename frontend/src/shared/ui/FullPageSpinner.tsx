import { useEffect, useState } from "react";
import { Button } from "./button";
import { Duck } from "./Duck";
import { ErrorState } from "./ErrorState";

/** EF-2 (shared-patterns): when a load starts reading as slow, and when it counts as failed. */
export const SLOW_MS = 10_000;
export const FAILED_MS = 30_000;

/**
 * Shown while a page or the current user is loading: the duck hops (stepped, still under reduced motion, R8I-9). EF-2: after
 * 10 s it adds "This is taking longer than usual." with Try again, and after 30 s it shows the error state instead.
 * Try again is the page's own refetch when it passes one, otherwise a reload.
 */
export function FullPageSpinner({ onRetry }: { onRetry?: () => unknown } = {}) {
  const [stage, setStage] = useState<"loading" | "slow" | "failed">("loading");
  useEffect(() => {
    const slow = setTimeout(() => setStage("slow"), SLOW_MS);
    const failed = setTimeout(() => setStage("failed"), FAILED_MS);
    return () => { clearTimeout(slow); clearTimeout(failed); };
  }, []);
  const retry = () => { if (onRetry) void onRetry(); else window.location.reload(); };
  if (stage === "failed") return <div className="flex min-h-[50vh] items-center justify-center"><ErrorState what="this page" onRetry={retry} /></div>;
  return (
    <div className="flex min-h-[50vh] flex-col items-center justify-center gap-2" role="status">
      <Duck pose="idle" size={60} className="animate-bounce [animation-timing-function:steps(4,end)] motion-reduce:animate-none" />
      <span className="font-mono text-xs text-muted-foreground">Loading…</span>
      {stage === "slow" && (
        <>
          <span className="text-sm text-muted-foreground">This is taking longer than usual.</span>
          <Button variant="outline" size="sm" onClick={retry}>Try again</Button>
        </>
      )}
    </div>
  );
}
