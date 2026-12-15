import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MoreHorizontalIcon, PinIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { useMe } from "@/features/auth";
import { api } from "@/shared/api/client";
import { isolate, personName } from "@/shared/lib/bidi";
import { formatWeekdayDay } from "@/shared/lib/dates";
import { buttonVariants } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/shared/ui/dropdown-menu";
import { toastError } from "@/shared/ui/toastError";
import type { CommunityPost } from "./api";

/*
 * The Clubroom team's pin (#1669, U-197 A; community-goals-r2.md CG-10): an admin pins one Community post to the top of
 * Everything and its own topic for 7 days, without a notification; pinning another replaces it.
 */

const PIN_DAYS = 7;
const KEY = ["community", "team-pin"] as const;
const POSTS_ONLY = "Only a post can be pinned, not a reply or a repost.";

type Pin = { postId: string; pinnedUntil: string };

/** The pin now, for admins (TP-4: with its author and excerpt, for the replace confirm). */
export function useTeamPin(enabled: boolean) {
  return useQuery({
    queryKey: KEY,
    queryFn: async () => (await api.GET("/api/admin/community/team-pin")).data ?? null,
    enabled,
  });
}

function usePinActions() {
  const queryClient = useQueryClient();
  const settle = () => queryClient.invalidateQueries({ queryKey: ["community"] });    // the pin, and the feed's order
  const pin = useMutation({
    mutationFn: async ({ postId, until }: { postId: string; until?: string }) =>
      (await api.PUT("/api/admin/community/posts/{postId}/team-pin", { params: { path: { postId } }, body: until ? { until } : {} })).data,
    onSettled: settle,
  });
  const unpin = useMutation({
    mutationFn: async (postId: string) => { await api.DELETE("/api/admin/community/posts/{postId}/team-pin", { params: { path: { postId } } }); },
    onSettled: settle,
  });
  return { pin, unpin };
}

/** "Ana Silva's post “Kit list for Saturday…”", or "Ana Silva's post with pictures" (TP-4: Community posts have no title). */
function whosePost(pin: { author?: { displayName?: string | null; login?: string | null } | null; excerpt?: string | null }): string {
  const who = personName(pin.author);
  return pin.excerpt ? `${who}'s post “${isolate(pin.excerpt)}”` : `${who}'s post with pictures`;
}

/**
 * An admin's ⋯ on a Community post (posts only, never replies or reposts): "Pin to the top for 7 days", or "Unpin" on
 * the pinned one. Pinning over another asks first. Both toasts offer Undo for 10 s.
 */
export function TeamPinMenu({ post, isPost }: { post: CommunityPost; isPost: boolean }) {
  const { data: me } = useMe();
  const admin = !!me?.admin;
  const { data: current } = useTeamPin(admin);
  const { pin, unpin } = usePinActions();
  const [replacing, setReplacing] = useState(false);
  if (!admin || !isPost || !post.id) return null;
  const postId = post.id;
  const pinnedHere = current?.postId === postId;
  const untilIfPinned = formatWeekdayDay(new Date(Date.now() + PIN_DAYS * 24 * 3600 * 1000));

  const putBack = (previous: Pin | null | undefined) => () => {
    // undo: the post pinned before gets its own time back; else nothing is pinned again
    const undoing = previous ? pin.mutateAsync({ postId: previous.postId, until: previous.pinnedUntil }) : unpin.mutateAsync(postId);
    void undoing.catch((error) => toastError(error, "put the pin back"));
  };
  const known = { COMMUNITY_TEAM_PIN_POSTS_ONLY: POSTS_ONLY };
  // errors: both callers handle them: the menu's .catch toasts, and the replace confirm shows them inside itself
  const doPin = () => pin.mutateAsync({ postId }).then((pinned) => {
    toast.success(`Pinned to the top until ${formatWeekdayDay(pinned?.pinnedUntil ?? new Date())}.`, {
      duration: 10_000, action: { label: "Undo", onClick: putBack(pinned?.replaced) },
    });
  });
  const doUnpin = () => {
    const was = current;
    unpin.mutate(postId, {
      onSuccess: () => toast.success("Unpinned.", {
        duration: 10_000,
        action: { label: "Undo", onClick: () => {
          if (!was) return;
          void pin.mutateAsync({ postId: was.postId, until: was.pinnedUntil }).catch((error) =>
            toastError(error, "put the pin back", { known: { COMMUNITY_TEAM_PIN_CANNOT_RESTORE: "The pin can't be put back any more. Pin the post again for a new 7 days." } }));
        } },
      }),
      onError: (error) => toastError(error, "unpin the post"),
    });
  };

  return (
    <>
      <DropdownMenu>
        {/* P1669F-1: each card's ⋯ names whose post it is */}
        <DropdownMenuTrigger aria-label={`More for ${personName(post.author)}'s post`} className={buttonVariants({ variant: "ghost", size: "sm" })}>
          <MoreHorizontalIcon aria-hidden="true" className="size-3.5" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {pinnedHere ? (
            <DropdownMenuItem onClick={() => { if (!unpin.isPending) doUnpin(); }}><PinIcon /> Unpin</DropdownMenuItem>
          ) : (
            <DropdownMenuItem onClick={() => {
              if (pin.isPending) return;
              if (current) setReplacing(true);                                 // one at a time: say what stops being pinned
              else void doPin().catch((error) => toastError(error, "pin the post", { known }));
            }}><PinIcon /> Pin to the top for 7 days</DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog open={replacing} onClose={() => setReplacing(false)} tone="default" action="pin the post" known={known}
                     title="Replace the pinned post?"
                     description={current ? `${whosePost(current)} stops being pinned. This post stays at the top until ${untilIfPinned}.` : ""}
                     confirmLabel="Pin this one" busyLabel="Pinning…"
                     onConfirm={doPin} />
    </>
  );
}

/**
 * TP-1 (the feed's half, waiting for the backend's teamPinnedUntil on post views): the line above the author of the
 * pinned post: "From the Clubroom team", and for admins " · until Tue 19 Jan". Renders nothing without that field.
 */
export function TeamPinLabel({ post }: { post: CommunityPost }) {
  const { data: me } = useMe();
  const until = (post as CommunityPost & { teamPinnedUntil?: string | null }).teamPinnedUntil;
  if (!until) return null;
  return (
    <p className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-muted-foreground">
      <PinIcon aria-hidden="true" className="size-3.5" />
      {/* P1669F-3 (CG-10): first in the card, a screen reader hears "Pinned, from the Clubroom team." */}
      <span className="sr-only">Pinned, from the Clubroom team.{me?.admin && ` Until ${formatWeekdayDay(until)}.`}</span>
      <span aria-hidden="true">From the Clubroom team{me?.admin && ` · until ${formatWeekdayDay(until)}`}</span>
    </p>
  );
}

