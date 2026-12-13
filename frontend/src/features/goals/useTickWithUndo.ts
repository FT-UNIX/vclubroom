import { toast } from "sonner";
import { celebrate } from "./celebrate";
import { useTickItem } from "./api";
import { UNDO_MS } from "@/shared/ui/useUndoable";

/**
 * One-tap ticks (E36-S01): a toast with Undo for UNDO_MS. #1097 (F457-1): the tick that finishes a goal says so, with
 * Share in chat beside Undo when `finish.share` is given (sharing is allowed and I don't announce my finishes already).
 */
export function useTickWithUndo() {
  const tick = useTickItem();
  return (itemId: string, done: boolean, title?: string, finish?: { goal?: string; share?: () => void }) => tick.mutate({ itemId, done }, {
    onSuccess: () => {
      if (!done) return;
      celebrate();
      const message = finish ? `You finished ${finish.goal ?? "the goal"}!` : title ? `Done: ${title}` : "Done";
      toast.success(message, {
        duration: UNDO_MS,
        action: { label: "Undo", onClick: () => tick.mutate({ itemId, done: false }, { onError: (e) => toast.error(e.message) }) },
        ...(finish?.share ? { cancel: { label: "Share in chat", onClick: finish.share } } : {}),
      });
    },
    onError: (e) => toast.error(e.message),
  });
}
