import { toast } from "sonner";
import { celebrate } from "./celebrate";
import { useTickItem } from "./api";
import { UNDO_MS } from "@/shared/ui/useUndoable";
import { describeError } from "@/shared/api/errors";

/** One-tap ticks (E36-S01): a toast with Undo for UNDO_MS. */
export function useTickWithUndo() {
  const tick = useTickItem();
  return (itemId: string, done: boolean, title?: string) => tick.mutate({ itemId, done }, {
    onSuccess: () => {
      if (done) celebrate();
      if (done) toast.success(title ? `Done: ${title}` : "Done", { duration: UNDO_MS, action: { label: "Undo", onClick: () => tick.mutate({ itemId, done: false }, { onError: (e) => toast.error(describeError(e)) }) } });
    },
    onError: (e) => toast.error(describeError(e)),
  });
}
