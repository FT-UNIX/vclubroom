import { lazy, Suspense, useEffect, useState } from "react";
import { afterPageSettles } from "@/shared/lib/afterPageSettles";
import { PushTaps } from "./PushTaps";

const Bridge = lazy(() => import("./PushBridge").then((m) => ({ default: m.PushBridge })));

/**
 * The page's half of push (PushBridge), loaded once the page has settled: it keeps the worker registered, the badge and
 * the device seen, so no page's first visit carries push's code (#541's size budget). Mounting it right after
 * the shell still fetched it during the first visit; it now waits for the load event, idle time and two seconds. What
 * can't wait (a tap on a push, ?pushRead, the first visit) is PushTaps', mounted at once (F531).
 */
export function PushBridge() {
  const [ready, setReady] = useState(false);
  useEffect(() => afterPageSettles(() => setReady(true)), []);
  return <><PushTaps />{ready && <Suspense fallback={null}><Bridge /></Suspense>}</>;
}
