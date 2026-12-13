import { type ComponentProps, type ComponentType, useEffect, useState } from "react";
import { toast } from "sonner";
import { lazyPart, partFailedText, StaleCode } from "@/shared/lib/lazyPart";
import type { RemoveWithReasonDialog as Eager } from "./RemoveWithReasonDialog";

type Props = ComponentProps<typeof Eager>;

// The removal form (rules, radios, a note) loads when it first opens: a club's feed has a Remove on every post and
// comment for moderators, and the club home and Community stay within their size budget (E43-S15)
const part = lazyPart<ComponentType<Props>>(() => import("./RemoveWithReasonDialog").then((m) => m.RemoveWithReasonDialog));

/** F465-1: start the download before the press (the post menu opening, a pointer on Remove), so it isn't dead. */
export const preloadRemoveWithReasonDialog = part.preload;

/**
 * RemoveWithReasonDialog, loaded on first open and then kept mounted, so closing still animates (like ReportDialog).
 * F465-2: if its code doesn't come, the page stays and the next press tries again. After a deploy the update bar says
 * it (F481-2), so the dialog just closes; otherwise a toast says why.
 */
export function RemoveWithReasonDialog(props: Props) {
  const [Dialog, setDialog] = useState<ComponentType<Props> | undefined>(() => part.loaded());
  const { open, onClose } = props;
  useEffect(() => {
    if (!open || Dialog) return;
    let live = true;
    part.load().then((loaded) => { if (live) setDialog(() => loaded); }, (error: unknown) => {
      if (!live) return;
      if (!(error instanceof StaleCode)) toast.error(partFailedText());
      onClose();                                                  // so the next press opens it (and loads) again
    });
    return () => { live = false; };
  }, [open, Dialog, onClose]);
  return Dialog ? <Dialog {...props} /> : null;
}
