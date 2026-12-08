import { toast } from "sonner";
import { PresenceAvatar } from "@/features/presence";
import { Button } from "@/shared/ui/button";
import { PersonRow } from "@/shared/ui/PersonRow";
import { useBlock, useBlocks } from "./api";

/** Settings › Privacy › Blocked people (E25-S01). Picture and @login tell people with the same name apart (E59-S04). */
export function BlockedPeople() {
  const { data: blocked = [] } = useBlocks();
  const change = useBlock();
  if (blocked.length === 0) return <p className="text-sm text-muted-foreground">You haven't blocked anyone. You can block someone from their profile.</p>;
  return (
    <ul aria-label="Blocked people" className="max-w-lg divide-y rounded-xl border">
      {blocked.map(({ person }) => {
        const name = person?.displayName || person?.login || "Someone";
        return (
          <PersonRow key={person?.id} avatar={<PresenceAvatar name={name} url={person?.avatarUrl} size={32} />} name={name}
            login={person?.login ?? undefined} className="text-sm" actions={<Button variant="outline" size="sm" disabled={change.isPending} onClick={() => change.mutate({ userId: person?.id ?? "", block: false }, {
              onSuccess: () => toast.success(`${person?.displayName ?? "They"} can reach you again.`),
              onError: (error) => toast.error(error.message),
            })}>Unblock</Button>} />
        );
      })}
    </ul>
  );
}
