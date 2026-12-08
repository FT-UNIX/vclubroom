import { CustomStatus, type Presence, PresenceDot, usePresence } from "@/features/presence";
import { Link } from "react-router";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { useUndoable } from "@/shared/ui/useUndoable";
import { useFriendAction, useFriendRequests, useFriends } from "./api";

type Person = { id?: string; login?: string; displayName?: string };

function PersonRow({ person, children, presence }: { person?: Person; children?: React.ReactNode; presence?: Presence }) {
  return (
    <li className="flex items-center justify-between gap-3 p-3 text-sm">
      <span className="flex min-w-0 items-center gap-2">
        {presence && <PresenceDot presence={presence} />}
        <Link to={`/u/${person?.login}`} className="truncate font-medium hover:underline">{person?.displayName ?? person?.login}</Link>
        <CustomStatus presence={presence} className="truncate text-xs" />
      </span>
      {children && <span className="flex shrink-0 gap-2">{children}</span>}
    </li>
  );
}

/** Settings › Friends (E26-S01): requests I received, my friends, and the requests I sent. */
export function FriendsPanel() {
  const { data: friends = [] } = useFriends();
  const { data: requests } = useFriendRequests();
  const act = useFriendAction();
  const undo = useUndoable();                                   // E57-S03: declining offers Undo
  const received = (Array.isArray(requests?.received) ? requests.received : []).filter((r) => !undo.isHidden(r.id ?? ""));
  const sent = Array.isArray(requests?.sent) ? requests.sent : [];
  const list = Array.isArray(friends) ? friends : [];
  const { data: presence } = usePresence(list.map((f) => f.person?.id));                // E32-S06
  const run = (action: Parameters<typeof act.mutate>[0], done: string) =>
    act.mutate(action, { onSuccess: () => toast.success(done), onError: (e) => toast.error(e.message) });

  return (
    <div className="space-y-6">
      {received.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-medium">Requests for you</h3>
          <ul aria-label="Friend requests for you" className="max-w-lg divide-y rounded-xl border">
            {received.map((r) => (
              <PersonRow key={r.id} person={r.person}>
                <Button size="sm" disabled={act.isPending}
                        onClick={() => run({ kind: "accept", requestId: r.id ?? "" }, `You and ${r.person?.displayName ?? "they"} are friends.`)}>Accept</Button>
                <Button variant="outline" size="sm" disabled={act.isPending}
                        onClick={() => undo.run(r.id ?? "", {
                          message: "Friend request declined.", commit: () => act.mutateAsync({ kind: "decline", requestId: r.id ?? "" }),
                        })}>Decline</Button>
              </PersonRow>
            ))}
          </ul>
        </div>
      )}
      <div className="space-y-2">
        <h3 className="text-sm font-medium">Your friends</h3>
        {list.length === 0
          ? <p className="text-sm text-muted-foreground">No friends yet. You can send a friend request from someone's profile. Only you see this list.</p>
          : (
            <ul aria-label="Your friends" className="max-w-lg divide-y rounded-xl border">
              {list.map((f) => <PersonRow key={f.person?.id} person={f.person} presence={presence?.get(f.person?.id ?? "")} />)}
            </ul>
          )}
      </div>
      {sent.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-medium">Requests you sent</h3>
          <ul aria-label="Friend requests you sent" className="max-w-lg divide-y rounded-xl border">
            {sent.map((r) => (
              <PersonRow key={r.id} person={r.person}>
                <Button variant="outline" size="sm" disabled={act.isPending}
                        onClick={() => run({ kind: "cancel", requestId: r.id ?? "" }, "Friend request cancelled.")}>Cancel</Button>
              </PersonRow>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
