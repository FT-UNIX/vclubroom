import { InfoIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { lisbonDay } from "@/shared/lib/dates";
import { useLocation } from "@/shared/navigation";
import { announcesSessionEnd, sessionEndLine } from "./announcement";

/** Not on /status, Log in or admin Health (AN-1, like site-banner.md SB-1). */
const QUIET = [/^\/status\/?$/, /^\/login(\/|$)/, /^\/admin\/health\/?$/];

const key = (personId: string) => `clubroom:u:${personId}:session-end-dismissed`;
function dismissedOn(personId: string): string | null {
  try { return localStorage.getItem(key(personId)); } catch { return null; }
}

/**
 * #1236 AN-1 (U-219 A): in the 24 h before the session end, a strip under the top bar in the neutral info tone (nothing
 * is wrong) saying when everyone logs in again. Dismissing hides it for the rest of the Lisbon day on this device for
 * this person; it comes back the next day until the end. The clock is checked every minute, so it appears and goes
 * without a reload.
 */
export function UpgradeBanner({ personId, endAt }: {
  personId: string;
  /** AN1-1: /api/me's sessionEndsAt, when this login ends; null (a login that doesn't end then) shows nothing */
  endAt: string | null | undefined;
}) {
  const { pathname } = useLocation();
  const [now, setNow] = useState(() => new Date());
  const [dismissed, setDismissed] = useState(() => dismissedOn(personId));
  useEffect(() => {
    if (!endAt) return;
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, [endAt]);

  if (!endAt || !announcesSessionEnd(endAt, now) || dismissed === lisbonDay(now) || QUIET.some((page) => page.test(pathname))) return null;

  function dismiss() {
    const today = lisbonDay(new Date());
    try { localStorage.setItem(key(personId), today); } catch { /* private mode: hidden for this visit only */ }
    setDismissed(today);
  }

  return (
    <div role="status" className="flex items-center gap-2 border-t bg-muted py-2 pl-[max(1rem,var(--sa-left))] pr-[max(0.5rem,var(--sa-right))] text-sm">
      <InfoIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      <p className="min-w-0 flex-1">{sessionEndLine(endAt)}</p>
      <button type="button" aria-label="Dismiss until tomorrow" onClick={dismiss}
              className="inline-flex size-8 shrink-0 items-center justify-center rounded-md hover:bg-accent pointer-coarse:size-11">
        <XIcon aria-hidden="true" className="size-4" />
      </button>
    </div>
  );
}
