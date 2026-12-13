import { useEffect, useRef, useState } from "react";
import { useRealtimeConnection } from "./RealtimeProvider";
import { BANNER_RANK, useTopBanner } from "@/shared/ui/AppBanner";

/** PD-1: how long a dropped live connection waits before it's said, and how long "Back." stays. */
export const RECONNECTING_AFTER_MS = 10_000;
export const BACK_FOR_MS = 3_000;

/**
 * PD-1 (#1358, design lead's partly-down pass): live updates down for 10 s while the browser is online read
 * "Reconnecting…" in a polite strip under the top bar; once back, "Back." for 3 s. Offline is the offline banner's
 * (v1.6.0), so nothing shows then.
 */
export function ReconnectingStrip() {
  const { client, connected } = useRealtimeConnection();
  const [shown, setShown] = useState<"reconnecting" | "back" | null>(null);
  const wasUp = useRef(false);
  useEffect(() => {
    if (!client) { setShown(null); return; }
    if (connected) {
      wasUp.current = true;
      setShown((now) => (now === "reconnecting" ? "back" : now));
      return;
    }
    if (!wasUp.current) return;                                   // the first connect isn't a reconnect
    const timer = setTimeout(() => { if (navigator.onLine !== false) setShown("reconnecting"); }, RECONNECTING_AFTER_MS);
    return () => clearTimeout(timer);
  }, [client, connected]);
  useEffect(() => {
    if (shown !== "back") return;
    const timer = setTimeout(() => setShown(null), BACK_FOR_MS);
    return () => clearTimeout(timer);
  }, [shown]);
  // HP-1 (#1628): one app banner at a time; while a higher one shows, this one waits, words and all (one live region)
  const top = useTopBanner(BANNER_RANK.reconnecting, shown !== null);
  return (
    <p role="status" className={top ? "border-b bg-muted px-4 py-1 text-center text-sm text-muted-foreground" : "sr-only"}>
      {!top ? "" : shown === "reconnecting" ? "Reconnecting…" : "Back."}
    </p>
  );
}
