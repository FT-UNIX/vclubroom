import { RotateCwIcon } from "lucide-react";
import { Button } from "./button";
import { Duck } from "./Duck";

/**
 * A load that failed (E57-S02): says so, with Retry, so an outage never looks like an empty list. `compact` for a
 * section inside a page (a line with Retry); the full version, with the confused duck, for a whole page or list.
 */
export function ErrorState({ what = "this", onRetry, retrying = false, compact = false, polite = false }: {
  /** What couldn't load, in a few words: "your clubs", "the posts". */
  what?: string;
  onRetry?: () => unknown;
  retrying?: boolean;
  compact?: boolean;
  /** R8I-5: a section among others (Home) says it politely (role=status), not as an alert. */
  polite?: boolean;
}) {
  const retry = onRetry && (
    <Button variant="outline" size="sm" disabled={retrying} onClick={() => void onRetry()}>
      <RotateCwIcon aria-hidden="true" className={retrying ? "animate-spin" : undefined} /> {retrying ? "Trying again…" : "Try again"}
    </Button>
  );
  if (compact) {
    return (
      <div role={polite ? "status" : "alert"} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed p-3 text-sm">
        <span>Couldn't load {what}.</span>
        {retry}
      </div>
    );
  }
  return (
    <div role="alert" className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed p-10 text-center">
      <Duck pose="confused" size={80} />
      <h2 className="text-lg font-semibold">Couldn't load {what}</h2>
      <p className="max-w-md text-sm text-muted-foreground">Check your connection, then try again. If it keeps happening, it's on our side.</p>
      {retry}
    </div>
  );
}
