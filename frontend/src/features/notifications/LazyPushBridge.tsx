import { useEffect, useState } from "react";
import { afterPageSettles } from "@/shared/lib/afterPageSettles";
import { onDemand, retryWhenOnline } from "@/shared/ui/onDemand";
import { PushTaps } from "./PushTaps";

// #1753: its file not coming (offline soon after a load) leaves it out until the device is back online, never the app
const Bridge = onDemand(() => import("./PushBridge").then((m) => m.PushBridge));

/**
 * The page's half of push (PushBridge), loaded once the page has settled: it keeps the worker registered, the badge and
 * the device seen, so no page's first visit carries push's code (#541's size budget). Mounting it right after
 * the shell still fetched it during the first visit; it now waits for the load event, idle time and two seconds. What
 * can't wait (a tap on a push, ?pushRead, the first visit) is PushTaps', mounted at once (F531).
 */
export function PushBridge() {
  const [ready, setReady] = useState(false);
  useEffect(() => afterPageSettles(() => setReady(true)), []);
  return <><PushTaps />{ready && <Bridge failed={retryWhenOnline} />}</>;
}
