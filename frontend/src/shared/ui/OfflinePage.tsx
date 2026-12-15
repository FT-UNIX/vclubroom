import { useEffect, useRef } from "react";
import { usePageTitle } from "@/shared/lib/usePageTitle";
import { Button } from "./button";
import { EmptyState } from "./EmptyState";

/** PT-9: how long after the connection comes back the page tries again by itself. */
export const BACK_ONLINE_RETRY_MS = 1000;

/**
 * PT-9 (#1699), case 1: a page that couldn't load because the browser is offline. Said politely (a status, not an
 * alert), with the napping duck; it tries again by itself once, a second after the connection is back.
 */
export function OfflinePage({ onRetry }: { onRetry: () => void }) {
  usePageTitle("You're offline");
  // the latest retry, so a re-render (a new function) never cancels the one coming back online schedules
  const retry = useRef(onRetry);
  useEffect(() => { retry.current = onRetry; });
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const back = () => { timer = setTimeout(() => retry.current(), BACK_ONLINE_RETRY_MS); };
    window.addEventListener("online", back, { once: true });
    return () => { window.removeEventListener("online", back); clearTimeout(timer); };
  }, []);
  return (
    <div role="status">
      <EmptyState pose="nap" page title="You're offline." description="This page needs a connection. It loads by itself when you're back."
                  action={<Button onClick={onRetry}>Try again</Button>} />
    </div>
  );
}
