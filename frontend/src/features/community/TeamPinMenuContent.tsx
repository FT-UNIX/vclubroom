import { useMutation, useQueryClient } from "@tanstack/react-query";
import { MoreHorizontalIcon, PinIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/shared/api/client";
import { isolate, personName } from "@/shared/lib/bidi";
import { formatWeekdayDay } from "@/shared/lib/dates";
import { buttonVariants } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/shared/ui/dropdown-menu";
import { toastError } from "@/shared/ui/toastError";
import type { CommunityPost } from "./api";
import { PIN_DAYS, type Pin, ADMINS_POSTS_ONLY, POSTS_ONLY, type TeamPinNow } from "./TeamPin";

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
 * An admin's ⋯ menu on a Community post, loaded on first use (TeamPin.tsx): "Pin to the top for 7 days", or "Unpin"
 * on the pinned one. Pinning over another asks first. Both toasts offer Undo for 10 s.
 */
export function TeamPinMenuContent({ post, postId, current, defaultOpen }: {
  post: CommunityPost; postId: string; current: TeamPinNow; defaultOpen?: boolean;
}) {
  const { pin, unpin } = usePinActions();
  const [replacing, setReplacing] = useState(false);
  const pinnedHere = current?.postId === postId;
  const untilIfPinned = formatWeekdayDay(new Date(Date.now() + PIN_DAYS * 24 * 3600 * 1000));

  const putBack = (previous: Pin | null | undefined) => () => {
    // undo: the post pinned before gets its own time back; else nothing is pinned again
    const undoing = previous ? pin.mutateAsync({ postId: previous.postId, until: previous.pinnedUntil }) : unpin.mutateAsync(postId);
    void undoing.catch((error) => toastError(error, "put the pin back"));
  };
  const known = { COMMUNITY_TEAM_PIN_POSTS_ONLY: POSTS_ONLY, COMMUNITY_TEAM_PIN_ADMIN_POSTS_ONLY: ADMINS_POSTS_ONLY };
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
      <DropdownMenu defaultOpen={defaultOpen}>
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
