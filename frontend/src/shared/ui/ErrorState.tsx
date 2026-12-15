import { RotateCwIcon } from "lucide-react";
import { Button } from "./button";
import { Duck } from "./Duck";
import { useState } from "react";
import { useOnline } from "@/shared/lib/useOnline";
import { TellUsLink } from "./TellUsLink";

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
  // HR-6: once a Try again has failed too, trying more won't fix it: offer to tell us
  const [tried, setTried] = useState(false);
  const tellUs = tried && !retrying && <TellUsLink />;
  // DL-1 (PT-9): offline, a failed load says so, politely, and comes back by itself (queries refetch on reconnect)
  const online = useOnline();
  const retry = onRetry && (
    <Button variant="outline" size="sm" disabled={retrying} onClick={() => { setTried(true); void onRetry(); }}>
      <RotateCwIcon aria-hidden="true" className={retrying ? "animate-spin" : undefined} /> {retrying ? "Trying again…" : "Try again"}
    </Button>
  );
  if (!online) {
    return compact ? (
      <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed p-3 text-sm">
        <span>You're offline. This loads by itself when you're back.</span>
        <span className="flex items-center gap-3">{retry}</span>
      </div>
    ) : (
      <div role="status" className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed p-10 text-center">
        <Duck pose="nap" size={80} />
        <h2 className="text-lg font-semibold">You're offline.</h2>
        <p className="max-w-md text-sm text-muted-foreground">This loads by itself when you're back.</p>
        {retry}
      </div>
    );
  }
  if (compact) {
    return (
      <div role={polite ? "status" : "alert"} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed p-3 text-sm">
        <span>Couldn't load {what}.</span>
        <span className="flex items-center gap-3">{tellUs}{retry}</span>
      </div>
    );
  }
  return (
    <div role="alert" className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed p-10 text-center">
      <Duck pose="confused" size={80} />
      <h2 className="text-lg font-semibold">Couldn't load {what}</h2>
      <p className="max-w-md text-sm text-muted-foreground">Check your connection, then try again. If it keeps happening, it's on our side.</p>
      {retry}
      {tellUs}
    </div>
  );
}
