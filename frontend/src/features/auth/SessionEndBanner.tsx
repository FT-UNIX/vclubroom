import { InfoIcon, XIcon } from "lucide-react";
import { AppBanner, BANNER_RANK } from "@/shared/ui/AppBanner";
import { useEffect, useState, useSyncExternalStore } from "react";
import { formatTime, lisbonDay } from "@/shared/lib/dates";
import { personalKey } from "@/shared/lib/signedInAs";
import { useLocation } from "@/shared/navigation";
import { Button } from "@/shared/ui/button";
import { useMe } from "./useMe";

const DAY_MS = 24 * 60 * 60 * 1000;
const noChange = () => () => {};
const dayFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Lisbon", weekday: "short", day: "numeric", month: "short" });
/** Never here: /status and Admin › Health say their own things; Log in is where they'll be anyway. */
const NOT_ON = ["/status", "/login", "/admin/health"];

/** Whether the banner is due at `now`: in the 24 h before the carried-over login ends (U-219 A). */
export function sessionEndBannerDue(endsAt: string | null | undefined, now = Date.now()): boolean {
  if (!endsAt) return false;
  const end = Date.parse(endsAt);
  return now >= end - DAY_MS && now < end;
}

function storedDismissal(): string | null {
  const key = personalKey("session-end-banner");
  try {
    return key ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}
/** SWW-7 (#1611): another tab's Dismiss reaches this one (the storage event). */
const onStorage = (changed: () => void) => {
  window.addEventListener("storage", changed);
  return () => window.removeEventListener("storage", changed);
};

/**
 * AN-1 (U-219 A, U-303 A; #1236): in the 24 h before carried-over logins end, every page says when, once a day:
 * "On Tue 12 Jan at 10:00, everyone needs to log in again once. Your messages, clubs and settings stay." Neutral (nothing
 * is wrong), with Dismiss, which hides it until tomorrow for this person on this device. Without /api/me's
 * sessionEndsAt, nothing shows.
 */
export function SessionEndBanner({ now: fixedNow }: { now?: number }) {
  const { data: me } = useMe();
  // PB-2: a tab left open across the window's start shows the strip then: one re-render at end − 24 h
  const [, setTick] = useState(0);
  const endsAtForTimer = me?.sessionEndsAt;
  useEffect(() => {
    if (!endsAtForTimer || fixedNow !== undefined) return;
    const wait = Date.parse(endsAtForTimer) - DAY_MS - Date.now();
    if (wait <= 0 || wait > 2 ** 31 - 1) return;                  // already in it, or too far for one timer
    const timer = window.setTimeout(() => setTick((n) => n + 1), wait + 1000);
    return () => window.clearTimeout(timer);
  }, [endsAtForTimer, fixedNow]);
  const now = fixedNow ?? Date.now();                              // read again on that re-render
  const { pathname } = useLocation();
  // the device's choice is read in the browser only: the server's render (the Next app) shows nothing, so they agree
  const inBrowser = useSyncExternalStore(noChange, () => true, () => false);
  const dismissedOn = useSyncExternalStore(onStorage, storedDismissal, () => null);
  const [hidden, setHidden] = useState(false);
  const endsAt = me?.sessionEndsAt;
  if (!inBrowser || !endsAt || hidden || dismissedOn === lisbonDay(now) || !sessionEndBannerDue(endsAt, now)
    || NOT_ON.some((path) => pathname.startsWith(path))) return null;
  const dismiss = () => {
    const key = personalKey("session-end-banner");
    try { if (key) localStorage.setItem(key, lisbonDay(now)); } catch { /* hidden for this visit only */ }
    setHidden(true);
    // PB-1: the strip goes from under the focused ×, so focus moves to the page
    requestAnimationFrame(() => document.getElementById("main")?.focus());
  };
  return (
    // HP-1: the fourth of the app banners (planned re-login)
    <AppBanner rank={BANNER_RANK.sessionEnd}>
    <div role="status" className="flex items-start gap-2 border-b bg-muted py-2 text-sm">
      <InfoIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <p className="flex-1">
        On {dayFormat.format(Date.parse(endsAt)).replace(",", "")} at {formatTime(endsAt)}, everyone needs to log in again once. Your messages, clubs and
        settings stay.
      </p>
      <Button variant="ghost" size="icon-xs" aria-label="Dismiss" onClick={dismiss}><XIcon aria-hidden="true" /></Button>
    </div>
    </AppBanner>
  );
}
