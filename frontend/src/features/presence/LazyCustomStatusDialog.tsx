import { lazyDialog } from "@/shared/ui/lazyDialog";

/**
 * The custom status dialog, loaded when it first opens: its select, field and dialog code stay out of the first visit
 * (E43-S03 size check). Once opened it stays mounted, so closing still animates. LZ-5 (#1697): through lazyDialog, so
 * a dialog that doesn't load never takes the page down (the update bar after a deploy, else a toast).
 */
const Form = lazyDialog<{ open: boolean; onClose: () => void }>(() => import("./CustomStatusDialog").then((m) => m.CustomStatusDialog));

export function CustomStatusDialog(props: { open: boolean; onClose: () => void }) {
  return <Form.Dialog {...props} />;
}

export const preloadCustomStatus = () => void Form.preload().catch(() => undefined);
