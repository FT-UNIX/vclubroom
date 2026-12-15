import { CheckIcon, CopyIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "@/shared/navigation";
import { Button, buttonVariants } from "@/shared/ui/button";
import { EmptyState } from "@/shared/ui/EmptyState";
import { type LoadFailureKind, whyLoadFailed } from "@/shared/lib/appUpdate";
import { reloadSoon } from "@/shared/lib/reloadSoon";
import { TellUsLink } from "@/shared/ui/TellUsLink";
import { isLoadFailure } from "@/shared/ui/deferredBoundary";
import { ErrorState } from "@/shared/ui/ErrorState";
import { OfflinePage } from "@/shared/ui/OfflinePage";

/**
 * A page that failed (release-1-5-gaps.md NX-3), in both apps: the SPA's route errors (ErrorPage) and the Next.js
 * app's error pages. errorId is what the server logged (Next's digest): people can quote it in a ticket. PT-9 (#1699),
 * in order: offline (the napping duck, and it tries again once the connection is back); a deploy replaced the page's
 * code (only when the server's version differs); a load that failed otherwise (ErrorState's words); and a real crash
 * ("Something went wrong on our side.", with its ID).
 */
export function ErrorView({ errorId, onRetry, error }: { errorId?: string; onRetry: () => void; error?: unknown }) {
  const why = usePageFailureKind(error);
  if (why === "offline") return <OfflinePage onRetry={onRetry} />;
  // UP-1 (EF-4): the page's code file is gone after a deploy, so trying again can't work; reloading gets the new one
  if (why === "stale") {
    return (
      <EmptyState pose="confused" page title="Clubroom was updated." description="Reload to get the new version."
                  action={<Button onClick={reloadSoon}>Reload</Button>} />
    );
  }
  // RL-3: a load that failed (online, same version, or no answer to the check): the shared ErrorState, exactly
  if (why === "other") return <div className="py-10"><ErrorState what="this page" onRetry={onRetry} /></div>;
  return (
    <EmptyState
      pose="confused"
      page
      title="Something went wrong on our side."
      description="Try again in a moment. If it keeps happening, the status page says whether we know."
      action={
        <div className="flex flex-col items-center gap-3">
          <div className="flex flex-wrap justify-center gap-2">
            <Button onClick={onRetry}>Try again</Button>
            <Link to="/status" className={buttonVariants({ variant: "outline" })}>Status</Link>
          </div>
          {errorId && <ErrorId id={errorId} />}
          <TellUsLink errorId={errorId} />{/* HR-6: the crash page always offers it */}
        </div>
      }
    />
  );
}

function ErrorId({ id }: { id: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(id);
      setCopied(true);
    } catch {
      // no clipboard (an insecure page, a refused permission): the ID stays on screen to copy by hand
    }
  };
  return (
    <p className="flex items-center gap-1 text-xs text-muted-foreground">
      <span>Error ID <span className="font-mono select-all">{id}</span></span>
      <Button variant="ghost" size="icon-sm" onClick={() => void copy()} aria-label="Copy error ID">
        {copied ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
      </Button>
      <span role="status" className="sr-only">{copied ? "Copied." : ""}</span>
    </p>
  );
}

/**
 * #1699: why the page failed. Offline and a crash (anything but a failed load) are known at once; a failed load waits
 * for the server's version (whyLoadFailed, 3 s at most) to tell a deploy from the network: meanwhile it reads as an
 * ordinary failed load, never a blank page, and turns into the update page if the version changed.
 */
function usePageFailureKind(error: unknown): LoadFailureKind | "crash" {
  const offlineNow = typeof navigator !== "undefined" && navigator.onLine === false;
  const load = isLoadFailure(error);
  const [why, setWhy] = useState<LoadFailureKind | null>(null);
  useEffect(() => {
    if (offlineNow || !load) return;
    let live = true;
    void whyLoadFailed(error).then((kind) => { if (live) setWhy(kind); });
    return () => { live = false; };
  }, [error, offlineNow, load]);
  if (offlineNow) return "offline";
  if (!load) return "crash";
  return why ?? "other";
}
