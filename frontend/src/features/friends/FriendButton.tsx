import { UserCheckIcon, UserPlusIcon } from "lucide-react";
import { RemoveFriendDialog } from "./RemoveFriendDialog";
import { isolate } from "@/shared/lib/bidi";
import { useState } from "react";
import { useFocusAfterSwap } from "@/shared/lib/useFocusAfterSwap";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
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
  // GP2-4 (#1810): the pressed button is replaced by the next state's, so focus goes to that one, not to the page
  const wrapper = useFocusAfterSwap(data?.status);
  const run = (action: Parameters<typeof act.mutate>[0], done: string) => {
    if (act.isPending) return;                                // PT-30: busy, not disabled; a press while it works does nothing
    act.mutate(action, { onSuccess: () => toast.success(done), onError: (e) => toastError(e, FRIEND_ACTION[action.kind] ?? "do that") });
  };
  const busy = (kind: string) => act.isPending && act.variables?.kind === kind;
  const waiting = (kind: string) => (act.isPending && !busy(kind)) || undefined;

  return <span ref={wrapper} className="contents">{button()}</span>;

  function button() {
  switch (data?.status) {
    case "NONE":
      return (
        <Button variant={primary} size="sm" busy={busy("send")} aria-disabled={waiting("send")} onClick={() => run({ kind: "send", userId }, `Friend request sent to ${isolate(name)}.`)}>
          <UserPlusIcon aria-hidden="true" /> Add friend
        </Button>
      );
    case "REQUESTED":
      return (
        // WCAG 2.5.3 (#1810): the name starts with the words on the button
        <Button variant="secondary" size="sm" busy={busy("cancel")} aria-label="Requested · Cancel the friend request"
                onClick={() => run({ kind: "cancel", requestId: data.requestId ?? "" }, "Friend request cancelled.")}>
          Requested · Cancel
        </Button>
      );
    case "RECEIVED":
      return (
        <span className="flex gap-2">
          <Button variant={primary} size="sm" busy={busy("accept")} aria-disabled={waiting("accept")}
                  onClick={() => run({ kind: "accept", requestId: data.requestId ?? "" }, `You and ${isolate(name)} are friends.`)}>Accept</Button>
          <Button variant="outline" size="sm" busy={busy("decline")} aria-disabled={waiting("decline")}
                  onClick={() => run({ kind: "decline", requestId: data.requestId ?? "" }, "Friend request declined.")}>Decline</Button>
        </span>
      );
    case "FRIENDS":
      return (
        <>
          <Button variant="secondary" size="sm" onClick={() => setConfirming(true)}>
            <UserCheckIcon aria-hidden="true" /> Friends
          </Button>
          {/* PF-1 (#1671): the one shared confirm, as People's ⋯ */}
          <RemoveFriendDialog userId={userId} name={name} open={confirming} onClose={() => setConfirming(false)} />
        </>
      );
    default:
      return null;
  }
  }
}
