import { type ComponentProps, lazy, Suspense } from "react";

const Offer = lazy(() => import("./PushOffer").then((m) => ({ default: m.PushOffer })));

/** The push offer (PU-1), loaded only where one may show, so no page's first visit carries it (#541's size budget). */
export function PushOffer(props: ComponentProps<typeof Offer>) {
  return <Suspense fallback={null}><Offer {...props} /></Suspense>;
}
