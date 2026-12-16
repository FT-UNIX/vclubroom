import { CheckIcon, PlusIcon, XIcon } from "lucide-react";
import { isolate } from "@/shared/lib/bidi";
import { useState } from "react";
import { Link } from "@/shared/navigation";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { useFollow, useFollowStats } from "./api";
import { UNDO_MS } from "@/shared/ui/useUndoable";
import { toastError } from "@/shared/ui/toastError";

/**
 * Follow or unfollow someone (E32-S07); friends are separate. The two states read apart at a glance (E59-S02 design
 * review): Follow is outline with a plus; Following is a muted fill with a check, and turns into "Unfollow" in
 * destructive ink on hover or focus with a mouse. Unfollowing offers Undo. One width for both, so a list's column
 * lines up. `following` is the state when the list already knows it; otherwise it's asked for.
 */
export function FollowButton({ userId, name, following: known }: { userId: string; name: string; following?: boolean }) {
  const { data } = useFollowStats(known === undefined ? userId : undefined);
  const follow = useFollow(userId);
  const [mine, setMine] = useState<boolean | undefined>(known);
  const following = mine ?? !!data?.followedByMe;
  const ready = mine !== undefined || !!data;
  const change = (next: boolean, offerUndo = true) => follow.mutate(next, {
    onSuccess: () => {
      setMine(next);
      if (!next && offerUndo) toast(`Unfollowed ${isolate(name)}.`, { duration: UNDO_MS, action: { label: "Undo", onClick: () => change(true, false) } });
    },
    onError: (e) => toastError(e, next ? `follow ${isolate(name)}` : `unfollow ${isolate(name)}`),
  });
  const swap = "pointer-fine:group-hover/follow:hidden pointer-fine:group-focus-visible/follow:hidden";
  return (
    <Button size="sm" variant={following ? "secondary" : "outline"} disabled={!ready || follow.isPending} className="group/follow min-w-28"
            aria-label={following ? `Unfollow ${name}` : `Follow ${name}`} onClick={() => change(!following)}>
      {following ? (
        <>
          <CheckIcon aria-hidden="true" className={swap} />
          <span className={swap}>Following</span>
          {/* PW-A 10 (#1074): touch has no hover to show "Unfollow": the × says a tap undoes it (with Undo after) */}
          <XIcon aria-hidden="true" className="hidden opacity-70 pointer-coarse:inline" />
          <span className="hidden text-destructive pointer-fine:group-hover/follow:inline pointer-fine:group-focus-visible/follow:inline">Unfollow</span>
        </>
      ) : <><PlusIcon aria-hidden="true" />Follow</>}
    </Button>
  );
}

/**
 * "12 followers · 3 following" on a profile, each a link to its list (E42-S07). Not shown at all to someone who may not
 * see the lists (E42-S08): no teaser number.
 */
export function FollowCounts({ userId, login }: { userId: string; login: string }) {
  const { data } = useFollowStats(userId);
  if (!data || data.listsVisible === false) return null;
  const followers = data.followers ?? 0;
  const link = "rounded-sm hover:underline outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
  return (
    <span className="text-sm text-muted-foreground">
      <Link to={`/u/${login}/followers`} className={link}>
        <strong className="text-foreground tabular-nums">{followers}</strong> {followers === 1 ? "follower" : "followers"}
      </Link>{" · "}
      <Link to={`/u/${login}/following`} className={link}>
        <strong className="text-foreground tabular-nums">{data.following ?? 0}</strong> following
      </Link>
    </span>
  );
}
