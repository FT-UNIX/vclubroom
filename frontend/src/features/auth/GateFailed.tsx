import { useEffect, useRef } from "react";
import { BACK_ONLINE_RETRY_MS } from "@/shared/lib/loadFailure";
import { Button } from "@/shared/ui/button";
import { ErrorState } from "@/shared/ui/ErrorState";
import { onDemand } from "@/shared/ui/onDemand";

// The route error page's own view (P1697-1, PT-9), loaded only when a gate has failed: it isn't on every member page
const PageFailed = onDemand(() => import("@/app/ErrorView").then((m) => m.ErrorView));

/**
 * LZ-3, P1697-1 (#1697): a setup gate that couldn't load replaces the page, so it says so as a page would. Offline, a
 * light line with the offline page's words, here at once (there's no network for more code), which tries again once
 * the connection is back; otherwise the error page's own view (a deploy, or "Couldn't load this page"), and if even that
 * can't load, the shared "Couldn't load this page" with Try again.
 */
export function GateFailed({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return <OfflineLine onRetry={onRetry} />;
  return <PageFailed error={error} onRetry={onRetry} failed={() => <div className="py-10"><ErrorState what="this page" onRetry={onRetry} /></div>} />;
}

function OfflineLine({ onRetry }: { onRetry: () => void }) {
  const retry = useRef(onRetry);
  useEffect(() => { retry.current = onRetry; });
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const back = () => { timer = setTimeout(() => retry.current(), BACK_ONLINE_RETRY_MS); };
    window.addEventListener("online", back, { once: true });
    return () => { window.removeEventListener("online", back); clearTimeout(timer); };
  }, []);
  return (
    <div role="status" className="flex flex-col items-center gap-3 py-16 text-center">
      <h1 className="text-xl font-semibold">You're offline.</h1>
      <p className="max-w-md text-sm text-muted-foreground">This page needs a connection. It loads by itself when you're back.</p>
      <Button onClick={onRetry}>Try again</Button>
    </div>
  );
}
