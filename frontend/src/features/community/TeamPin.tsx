import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { MoreHorizontalIcon, PinIcon } from "lucide-react";
import { useMe } from "@/features/auth";
import { api } from "@/shared/api/client";
import { personName } from "@/shared/lib/bidi";
import { formatWeekdayDay } from "@/shared/lib/dates";
import { buttonVariants } from "@/shared/ui/button";
import { DeferredMenu } from "@/shared/ui/deferredMenu";
import type { CommunityPost } from "./api";

/*
 * The Clubroom team's pin (#1669, U-197 A; community-goals-r2.md CG-10): an admin pins one Community post to the top of
 * Everything and its own topic for 7 days, without a notification; pinning another replaces it.
 */

export const PIN_DAYS = 7;
const KEY = ["community", "team-pin"] as const;
export const POSTS_ONLY = "Only a post can be pinned, not a reply or a repost.";
export const ADMINS_POSTS_ONLY = "Only a Clubroom admin's post can be pinned for the team.";

export type Pin = { postId: string; pinnedUntil: string };

/** The pin now, for admins (TP-4: with its author and excerpt, for the replace confirm). */
export function useTeamPin(enabled: boolean) {
  return useQuery({
    queryKey: KEY,
    queryFn: async () => (await api.GET("/api/admin/community/team-pin")).data ?? null,
    enabled,
  });
}

/** The pin now, as the admins' query has it. */
export type TeamPinNow = ReturnType<typeof useTeamPin>["data"];

const load = () => import("./TeamPinMenuContent");

/**
 * An admin's ⋯ on a Community post (posts only, never replies or reposts, nor a removed post, which can't be pinned).
 * G-14 (#1764): Pin only on an admin's post, which the team pin shows under that admin's name; until post views say
 * whether their author is an admin, that's the viewer's own. Unpin stays on whatever is pinned, anyone's.
 * Only admins ever use it, so its menu, confirm and toasts load on first use (TeamPinMenuContent.tsx); until then this
 * trigger has the menu trigger's look and name, so nothing moves.
 */
export function TeamPinMenu({ post, isPost }: { post: CommunityPost; isPost: boolean }) {
  const { data: me } = useMe();
  const admin = !!me?.admin;
  const { data: current } = useTeamPin(admin);
  if (!admin || !isPost || !post.id || post.removal) return null;
  if (!post.mine && current?.postId !== post.id) return null;
  const postId = post.id;
  return (
    <DeferredMenu load={load}
                  menu={(m) => <m.TeamPinMenuContent post={post} postId={postId} current={current} defaultOpen />}
                  trigger={(props) => (
                    // P1669F-1: each card's ⋯ names whose post it is
                    <button {...props} aria-label={`More for ${personName(post.author)}'s post`} className={buttonVariants({ variant: "ghost", size: "sm" })}>
                      <MoreHorizontalIcon aria-hidden="true" className="size-3.5" />
                    </button>
                  )} />
  );
}

/**
 * TP-1 (the feed's half, waiting for the backend's teamPinnedUntil on post views): the line above the author of the
 * pinned post: "From the Clubroom team", and for admins " · until Tue 19 Jan". Renders nothing without that field.
 */
export function TeamPinLabel({ post }: { post: CommunityPost }) {
  const { data: me } = useMe();
  const until = (post as CommunityPost & { teamPinnedUntil?: string | null }).teamPinnedUntil;
  const over = usePassed(until);
  if (!until || over) return null;
  return (
    <p className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-muted-foreground">
      <PinIcon aria-hidden="true" className="size-3.5" />
      {/* P1669F-3 (CG-10): first in the card, a screen reader hears "Pinned, from the Clubroom team." */}
      <span className="sr-only">Pinned, from the Clubroom team.{me?.admin && ` Until ${formatWeekdayDay(until)}.`}</span>
      <span aria-hidden="true">From the Clubroom team{me?.admin && ` · until ${formatWeekdayDay(until)}`}</span>
    </p>
  );
}

/** The longest a browser timer waits (about 24.8 days); a pin lasts 7, so one timer always reaches its end. */
const MAX_TIMER_MS = 2_147_483_647;

/**
 * #1669 (design lead's acceptance): when the pin ends, its label and "until" go at once on the page that's open; the card
 * moves back to its place with the feed's next refetch. True once `at` has passed.
 */
function usePassed(at: string | null | undefined): boolean {
  const end = at ? Date.parse(at) : NaN;
  const [passed, setPassed] = useState(() => !Number.isNaN(end) && end <= Date.now());
  const [seen, setSeen] = useState(at);
  if (seen !== at) { setSeen(at); setPassed(!Number.isNaN(end) && end <= Date.now()); }   // a new pin, or Undo's
  useEffect(() => {
    if (Number.isNaN(end) || passed) return;
    const timer = setTimeout(() => setPassed(true), Math.min(Math.max(0, end - Date.now()), MAX_TIMER_MS));
    return () => clearTimeout(timer);
  }, [end, passed]);
  return passed;
}
