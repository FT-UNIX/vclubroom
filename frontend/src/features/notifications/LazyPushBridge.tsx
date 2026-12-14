import { lazy, Suspense } from "react";

const Bridge = lazy(() => import("./PushBridge").then((m) => ({ default: m.PushBridge })));

/**
 * The page's half of push (PushBridge), loaded once the shell is up: it only reacts (a tap on a push, the badge, keeping
 * the device seen), so no page's first visit carries push's code (#541's size budget).
 */
export function PushBridge() {
  return <Suspense fallback={null}><Bridge /></Suspense>;
}
