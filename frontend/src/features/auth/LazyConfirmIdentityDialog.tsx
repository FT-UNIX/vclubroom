import { useSyncExternalStore } from "react";
import { answerConfirm, confirmAsked, subscribeConfirm } from "@/shared/lib/confirmIdentity";
import { lazyDialog } from "@/shared/ui/lazyDialog";

// The size budget (E43-S15): the dialog (CodeField, the password and 42 views) loads the first time an action asks
// "Confirm it's you", not with every page; the shell carries only this and the store it reads. LZ-5 (#1697): through
// lazyDialog, so a dialog that doesn't load never takes the page down (the update bar after a deploy, else a toast),
// and the action that asked is told no.
const Form = lazyDialog<{ open: boolean; onClose: () => void }>(() => import("./ConfirmIdentityDialog").then((m) =>
  function ConfirmForm(props: { open: boolean; onClose: () => void }) {
    void props;                                                    // the dialog reads the store itself
    return <m.ConfirmIdentityDialog />;
  }));

/** ConfirmIdentityDialog, loaded on the first ask and then kept mounted, so closing still animates (like ReportDialog). */
export function ConfirmIdentityDialog() {
  const asked = !!useSyncExternalStore(subscribeConfirm, confirmAsked, () => null);
  return <Form.Dialog open={asked} onClose={() => answerConfirm(false)} />;
}
