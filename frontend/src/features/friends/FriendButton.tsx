import { UserCheckIcon, UserPlusIcon } from "lucide-react";
import { isolate } from "@/shared/lib/bidi";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { useFriendAction, useFriendship } from "./api";
import { toastError } from "@/shared/ui/toastError";

/** On someone's profile (E26-S01): Add friend, Requested (Cancel), Accept and Decline, or Friends (Remove friend). */
/**
 * States (Friends, Requested) are a muted fill; actions (Add friend, Accept) are filled on a profile and outline in a
 * list (`inList`, P-4: one primary per view), as FollowButton does (E59-S02 design review).
 */
/** #1348: what each friend action does, for its failure in words. */
const FRIEND_ACTION: Record<string, string> = {
  send: "send the friend request", accept: "accept the friend request", decline: "decline the friend request",
  cancel: "cancel the friend request", unfriend: "remove the friend",
};

export function FriendButton({ userId, name, inList = false }: { userId: string; name: string; inList?: boolean }) {
  const primary = inList ? "outline" : "default";
  const { data } = useFriendship(userId);
  const act = useFriendAction();
  const [confirming, setConfirming] = useState(false);
  const run = (action: Parameters<typeof act.mutate>[0], done: string) =>
    act.mutate(action, { onSuccess: () => toast.success(done), onError: (e) => toastError(e, FRIEND_ACTION[action.kind] ?? "do that") });

  switch (data?.status) {
    case "NONE":
      return (
        <Button variant={primary} size="sm" disabled={act.isPending} onClick={() => run({ kind: "send", userId }, `Friend request sent to ${isolate(name)}.`)}>
          <UserPlusIcon aria-hidden="true" /> Add friend
        </Button>
      );
    case "REQUESTED":
      return (
        <Button variant="secondary" size="sm" disabled={act.isPending} aria-label="Requested: cancel the friend request"
                onClick={() => run({ kind: "cancel", requestId: data.requestId ?? "" }, "Friend request cancelled.")}>
          Requested · Cancel
        </Button>
      );
    case "RECEIVED":
      return (
        <span className="flex gap-2">
          <Button variant={primary} size="sm" disabled={act.isPending}
                  onClick={() => run({ kind: "accept", requestId: data.requestId ?? "" }, `You and ${isolate(name)} are friends.`)}>Accept</Button>
          <Button variant="outline" size="sm" disabled={act.isPending}
                  onClick={() => run({ kind: "decline", requestId: data.requestId ?? "" }, "Friend request declined.")}>Decline</Button>
        </span>
      );
    case "FRIENDS":
      return (
        <>
          <Button variant="secondary" size="sm" onClick={() => setConfirming(true)}>
            <UserCheckIcon aria-hidden="true" /> Friends
          </Button>
          {/* FB-1 (#1719 review): the same words as People's, "Unfriend" is off our word list */}
          <ConfirmDialog action="remove the friend" open={confirming} title={`Remove ${isolate(name)} as a friend?`}
                         description="They aren't told. You can send them a friend request again later."
                         confirmLabel="Remove friend" busyLabel="Removing…" onClose={() => setConfirming(false)}
                         onConfirm={() => act.mutateAsync({ kind: "unfriend", userId }).then(() => { toast.success(`You and ${isolate(name)} are no longer friends.`); })} />
        </>
      );
    default:
      return null;
  }
}
