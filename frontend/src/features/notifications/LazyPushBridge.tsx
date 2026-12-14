import { lazy, Suspense, useEffect, useState } from "react";
import { PushTaps } from "./PushTaps";

const Bridge = lazy(() => import("./PushBridge").then((m) => ({ default: m.PushBridge })));

/** How long after the page has loaded and gone idle push's code follows. */
const AFTER_MS = 2000;

/**
 * The page's half of push (PushBridge), loaded once the page has settled: it keeps the worker registered, the badge and
 * the device seen, so no page's first visit carries push's code (#541's size budget). Mounting it right after
 * the shell still fetched it during the first visit; it now waits for the load event, idle time and two seconds. What
 * can't wait (a tap on a push, ?pushRead, the first visit) is PushTaps', mounted at once (F531).
 */
export function PushBridge() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let timer: number | undefined;
    let idle: number | undefined;
    const later = () => {
      const go = () => { timer = window.setTimeout(() => setReady(true), AFTER_MS); };
      if ("requestIdleCallback" in window) idle = window.requestIdleCallback(go);
      else go();
    };
    if (document.readyState === "complete") later();
    else window.addEventListener("load", later, { once: true });
    return () => {
      window.removeEventListener("load", later);
      if (idle !== undefined) window.cancelIdleCallback(idle);
      window.clearTimeout(timer);
    };
  }, []);
  return <><PushTaps />{ready && <Suspense fallback={null}><Bridge /></Suspense>}</>;
}
