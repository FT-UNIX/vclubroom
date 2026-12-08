import { toast } from "sonner";
import { celebrate } from "./celebrate";
import { useTickItem } from "./api";

/** One-tap ticks (E36-S01): a toast with Undo for about 5 seconds. */
export function useTickWithUndo() {
  const tick = useTickItem();
  return (itemId: string, done: boolean, title?: string) => tick.mutate({ itemId, done }, {
    onSuccess: () => {
      if (done) celebrate();
      if (done) toast.success(title ? `Done: ${title}` : "Done", { duration: 5000, action: { label: "Undo", onClick: () => tick.mutate({ itemId, done: false }, { onError: (e) => toast.error(e.message) }) } });
    },
    onError: (e) => toast.error(e.message),
  });
}
