import { Link } from "react-router";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { useFollow, useFollowStats } from "./api";

/** Follow or unfollow someone (E32-S07); friends are separate. */
export function FollowButton({ userId, name }: { userId: string; name: string }) {
  const { data } = useFollowStats(userId);
  const follow = useFollow(userId);
  const following = !!data?.followedByMe;
  return (
    <Button size="sm" variant="outline" disabled={!data || follow.isPending}
            aria-label={following ? `Unfollow ${name}` : `Follow ${name}`}
            onClick={() => follow.mutate(!following, { onError: (e) => toast.error(e.message) })}>
      {following ? "Following" : "Follow"}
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
  const link = "rounded-sm hover:underline outline-none focus-visible:outline-2 focus-visible:outline-ring";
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
