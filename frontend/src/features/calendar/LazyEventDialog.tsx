import type { ComponentProps } from "react";
import { lazyDialog } from "@/shared/ui/lazyDialog";
import type { EventDialog as Eager } from "./EventDialog";

type Props = ComponentProps<typeof Eager>;

/*
 * The event form (EventDialog: zod, react-hook-form, the media picker) for managers only: it loads on the first
 * opening, not with the events page every member opens (E43-S05: about 45 KB of the page's first visit). Kept
 * mounted after that, so closing keeps its animation and a second opening is instant. LD-1 (the headroom review):
 * through lazyDialog, so its triggers warm it and show busy, and a form that doesn't load never takes the page down
 * (the update bar after a deploy; otherwise a toast).
 */
const Form = lazyDialog<Props & { onClose: () => void }>(() => import("./EventDialog").then((m) =>
  function EventForm({ onClose, ...props }: Props & { onClose: () => void }) {
    void onClose;                                                  // lazyDialog's: a failed load closes through onOpenChange
    return <m.EventDialog {...props} />;
  }));

export function LazyEventDialog(props: Props) {
  return <Form.Dialog {...props} onClose={() => props.onOpenChange(false)} />;
}

/** A trigger's warm-up (pointer enter, focus) and busy state while the form's code is coming (HR-2, PT-30). */
export const preloadEventDialog = () => void Form.preload().catch(() => undefined);
export const useEventDialogLoading = Form.useLoading;
