import type { ComponentProps } from "react";
import { onDemand } from "@/shared/ui/onDemand";
import type { PushOffer as Eager } from "./PushOffer";

// LZ-6 (#1697): an offer that can't load is left out
const Offer = onDemand(() => import("./PushOffer").then((m) => m.PushOffer));

/** The push offer (PU-1), loaded only where one may show, so no page's first visit carries it (#541's size budget). */
export function PushOffer(props: ComponentProps<typeof Eager>) {
  return <Offer {...props} />;
}
