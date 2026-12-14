import { type ComponentProps, lazy, Suspense, useState } from "react";
import type { RemoveWithReasonDialog as Eager } from "./RemoveWithReasonDialog";

// The removal form (rules, radios, a note) loads when it first opens: a club's feed has a Remove on every post and
// comment for moderators, and the club home and Community stay within their size budget (E43-S15)
const Dialog = lazy(() => import("./RemoveWithReasonDialog").then((m) => ({ default: m.RemoveWithReasonDialog })));

/** RemoveWithReasonDialog, loaded on first open and then kept mounted, so closing still animates (like ReportDialog). */
export function RemoveWithReasonDialog(props: ComponentProps<typeof Eager>) {
  const [opened, setOpened] = useState(props.open);
  if (props.open && !opened) setOpened(true);
  if (!opened) return null;
  return <Suspense fallback={null}><Dialog {...props} /></Suspense>;
}
