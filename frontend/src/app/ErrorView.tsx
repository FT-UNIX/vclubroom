import { CheckIcon, CopyIcon } from "lucide-react";
import { useState } from "react";
import { Link } from "@/shared/navigation";
import { Button, buttonVariants } from "@/shared/ui/button";
import { EmptyState } from "@/shared/ui/EmptyState";
import { isStaleCodeError } from "@/shared/lib/appUpdate";
import { reloadSoon } from "@/shared/lib/reloadSoon";
import { TellUsLink } from "@/shared/ui/TellUsLink";

/**
 * A page that failed on our side (release-1-5-gaps.md NX-3), in both apps: the SPA's route errors (ErrorPage) and
 * the Next.js app's error pages. errorId is what the server logged (Next's digest): people can quote it in a ticket.
 */
export function ErrorView({ errorId, onRetry, error }: { errorId?: string; onRetry: () => void; error?: unknown }) {
  // UP-1 (EF-4): the page's code file is gone after a deploy, so trying again can't work; reloading gets the new one
  if (isStaleCodeError(error)) {
    return (
      <EmptyState pose="confused" page title="Clubroom was updated." description="Reload to get the new version."
                  action={<Button onClick={reloadSoon}>Reload</Button>} />
    );
  }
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
