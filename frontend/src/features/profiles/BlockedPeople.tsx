import { PresenceAvatar } from "@/features/presence";
import { isolate, plainPersonName } from "@/shared/lib/bidi";
import { Button } from "@/shared/ui/button";
import { ErrorState } from "@/shared/ui/ErrorState";
import { PersonRow } from "@/shared/ui/PersonRow";
import { Skeleton } from "@/shared/ui/skeleton";
import { Loading } from "@/shared/ui/Loading";
import { useBlock, useBlocks } from "./api";
import { useUndoable } from "@/shared/ui/useUndoable";

/** Settings › Privacy › Blocked people (E25-S01). Picture and @login tell people with the same name apart (E59-S04). */
export function BlockedPeople() {
  const { data: blocked, isPending, isError, refetch, isRefetching } = useBlocks();
  const change = useBlock();
  const undo = useUndoable();                     // DC-2: unblocking goes at once, with Undo; the call waits for the toast
  // SP-1: "You haven't blocked anyone" only for a list that loaded empty. While loading or after an error it would
  // tell someone checking on a harasser that they aren't blocked.
  if (isPending) return <Loading label="Loading blocked people…"><Skeleton className="h-24 max-w-lg" /></Loading>;   // PB-1
  if (isError || !blocked) return <ErrorState compact what="your blocked people" onRetry={() => void refetch()} retrying={isRefetching} />;
  const shown = blocked.filter(({ person }) => !undo.isHidden(person?.id ?? ""));
  if (shown.length === 0) return <p className="text-sm text-muted-foreground">You haven't blocked anyone. You can block someone from their profile.</p>;
  return (
    <ul aria-label="Blocked people" className="max-w-lg divide-y rounded-xl border">
      {shown.map(({ person }) => {
        const name = plainPersonName(person);                         // CH-1: isolated below, where it meets a sentence
        return (
          <PersonRow key={person?.id} avatar={<PresenceAvatar name={name} url={person?.avatarUrl} size={32} />} name={name}
            login={person?.login ?? undefined} className="text-sm" actions={<Button variant="outline" size="sm" onClick={() => undo.run(person?.id ?? "", {
              message: `You unblocked ${isolate(name)}.`,
              action: `unblock ${isolate(name)}`,
              commit: () => change.mutateAsync({ userId: person?.id ?? "", block: false }),
            })}>Unblock</Button>} />
        );
      })}
    </ul>
  );
}
