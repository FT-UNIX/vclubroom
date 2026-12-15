import type { ComponentProps } from "react";
import { lazyDialog } from "@/shared/ui/lazyDialog";
import type { RemoveWithReasonDialog as Eager } from "./RemoveWithReasonDialog";

// The removal form (rules, radios, a note) loads when it first opens: a club's feed has a Remove on every post and
// comment for moderators, and the club home and Community stay within their size budget (E43-S15). LZ-5 (#1697):
// through lazyDialog, so a form that doesn't load never takes the page down (the update bar after a deploy, else a
// toast), and callers can warm it and show busy.
const Form = lazyDialog<ComponentProps<typeof Eager>>(() => import("./RemoveWithReasonDialog").then((m) => m.RemoveWithReasonDialog));

/** RemoveWithReasonDialog, loaded on first open and then kept mounted, so closing still animates (like ReportDialog). */
export function RemoveWithReasonDialog(props: ComponentProps<typeof Eager>) {
  return <Form.Dialog {...props} />;
}

export const preloadRemoveWithReason = () => void Form.preload().catch(() => undefined);
export const useRemoveWithReasonLoading = Form.useLoading;
