import { UserCheckIcon, UserPlusIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { useFriendAction, useFriendship } from "./api";

/** On someone's profile (E26-S01): Add friend, Requested (Cancel), Accept and Decline, or Friends (Unfriend). */
/** `inList`: a row in a list of people, where every action is outline (P-4: one primary per view). */
export function FriendButton({ userId, name, inList = false }: { userId: string; name: string; inList?: boolean }) {
  const primary = inList ? "outline" : "default";
  const { data } = useFriendship(userId);
  const act = useFriendAction();
  const [confirming, setConfirming] = useState(false);
  const run = (action: Parameters<typeof act.mutate>[0], done: string) =>
    act.mutate(action, { onSuccess: () => toast.success(done), onError: (e) => toast.error(e.message) });

  switch (data?.status) {
    case "NONE":
      return (
        <Button variant={primary} size="sm" disabled={act.isPending} onClick={() => run({ kind: "send", userId }, `Friend request sent to ${name}.`)}>
          <UserPlusIcon aria-hidden="true" /> Add friend
        </Button>
      );
    case "REQUESTED":
      return (
        <Button variant="outline" size="sm" disabled={act.isPending} aria-label="Requested: cancel the friend request"
                onClick={() => run({ kind: "cancel", requestId: data.requestId ?? "" }, "Friend request cancelled.")}>
          Requested · Cancel
        </Button>
      );
    case "RECEIVED":
      return (
        <span className="flex gap-2">
          <Button variant={primary} size="sm" disabled={act.isPending}
                  onClick={() => run({ kind: "accept", requestId: data.requestId ?? "" }, `You and ${name} are friends.`)}>Accept</Button>
          <Button variant="outline" size="sm" disabled={act.isPending}
                  onClick={() => run({ kind: "decline", requestId: data.requestId ?? "" }, "Friend request declined.")}>Decline</Button>
        </span>
      );
    case "FRIENDS":
      return (
        <>
          <Button variant="outline" size="sm" onClick={() => setConfirming(true)}>
            <UserCheckIcon aria-hidden="true" /> Friends
          </Button>
          <ConfirmDialog open={confirming} title={`Unfriend ${name}?`}
                         description="You'll no longer be friends. They aren't told, and either of you can send a new request later."
                         confirmLabel="Unfriend" onClose={() => setConfirming(false)}
                         onConfirm={() => act.mutateAsync({ kind: "unfriend", userId }).then(() => { toast.success(`You and ${name} are no longer friends.`); })} />
        </>
      );
    default:
      return null;
  }
}
