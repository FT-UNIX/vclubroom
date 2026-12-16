import { toast } from "sonner";
import { isolate } from "@/shared/lib/bidi";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { useFriendAction } from "./api";

/**
 * PF-1 (#1671, PT-29: "Remove friend", never "Unfriend"): the one confirm for removing a friend, from People's ⋯ and
 * from a profile's Friends button alike.
 */
export function RemoveFriendDialog({ userId, name, open, onClose }: { userId: string; name: string; open: boolean; onClose: () => void }) {
  const act = useFriendAction();
  return (
    <ConfirmDialog action="remove the friend" open={open} title={`Remove ${isolate(name)} as a friend?`}
                   description="You'll no longer be friends. They aren't told, and either of you can send a new request later."
                   confirmLabel="Remove friend" busyLabel="Removing…" onClose={onClose}
                   onConfirm={() => act.mutateAsync({ kind: "unfriend", userId }).then(() => { toast.success(`You and ${isolate(name)} are no longer friends.`); })} />
  );
}
