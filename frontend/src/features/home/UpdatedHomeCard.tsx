import { useEffect, useRef, useSyncExternalStore } from "react";
import { rememberExistedBefore } from "@/shared/lib/switchNote";
import { appUpdateState, subscribeAppUpdate } from "@/shared/lib/appUpdate";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMe } from "@/features/auth";
import { api } from "@/shared/api/client";
import { Link } from "@/shared/navigation";
import { Button, buttonVariants } from "@/shared/ui/button";
import { toastError } from "@/shared/ui/toastError";

/** Whether AN-3's card is due: an account from before the 1.5.0 cut that hasn't dismissed it (UC-1). */
export function useUpdateCardDue(): boolean {
  const { data: me } = useMe();
  const queryClient = useQueryClient();
  // SWW-7 (#1611): a Dismiss in another tab hides it here too, without waiting for /api/me again
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.key !== DISMISSED_KEY) return;
      queryClient.setQueryData(["me"], (current: object | null | undefined) => (current ? { ...current, updateCardDue: false } : current));
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [queryClient]);
  // FUB-2 (#1359): never with the update bar: while this tab is behind (a newer release, or a rollback) the bar's Reload
  // comes first, and the card waits for the reloaded tab
  const behind = useSyncExternalStore(subscribeAppUpdate, () => appUpdateState().behind, () => false);
  // WN-2a (#1861): people land on Home first, and may dismiss this card before opening What's new or Help; what makes
  // "Logged out once?" theirs is remembered here too, while the card is due
  useEffect(() => { rememberExistedBefore(me); }, [me]);
  return !!me?.updateCardDue && !behind;
}

const DISMISSED_KEY = "clubroom:update-card-dismissed";

/**
 * AN-3 (#1236 RD-5, LY-8's second card): "Clubroom has been updated", once per account after the first login on 1.5.0.
 * See what's new opens the 1.5.0 notes; only Dismiss hides it, everywhere (stored on the server).
 */
export function UpdatedHomeCard() {
  const queryClient = useQueryClient();
  const card = useRef<HTMLElement>(null);
  const dismiss = useMutation({
    mutationFn: async () => { await api.POST("/api/me/update-card/dismiss"); },
    onMutate: () => {
      // P1236C-1: where focus goes once the card is gone: the card that takes its place, else Home's h1
      const list = card.current?.parentElement ?? null;
      const index = list ? [...list.children].indexOf(card.current!) : -1;
      const before = queryClient.getQueryData(["me"]);
      rememberExistedBefore(before as { id?: string; updateCardDue?: boolean } | undefined);   // WN-2a: at the latest, here
      queryClient.setQueryData(["me"], (me: object | null | undefined) => (me ? { ...me, updateCardDue: false } : me));
      afterPaint(() => focusAfterDismiss(list, index));
      try { localStorage.setItem(DISMISSED_KEY, String(Date.now())); } catch { /* the other tabs learn it from /api/me */ }
      return { before };
    },
    onError: (error, _vars, context) => {
      queryClient.setQueryData(["me"], context?.before);                      // it comes back, with why
      toastError(error, "dismiss the card");
      afterPaint(() => document.getElementById("updated-card-dismiss")?.focus());
    },
  });
  return (
    <section ref={card} aria-labelledby="updated-card-title" className="space-y-2 rounded-xl border bg-card px-4 py-3 text-sm">
      <h2 id="updated-card-title" className="font-semibold">Clubroom has been updated</h2>
      <p>A new Home, notifications on your phone, and clearer messages when something goes wrong.</p>
      <div className="flex flex-wrap gap-2">
        <Link to="/whats-new#v1-5-0" className={buttonVariants({ size: "sm" })}>See what's new</Link>
        <Button id="updated-card-dismiss" variant="outline" size="sm" busy={dismiss.isPending} onClick={() => dismiss.mutate()}>Dismiss</Button>
      </div>
    </section>
  );
}

/** Once React has drawn the change. */
function afterPaint(run: () => void) {
  requestAnimationFrame(() => requestAnimationFrame(run));
}

/** The card now in the dismissed one's place (its heading, or the card), else Home's h1; focusable without a tab stop. */
function focusAfterDismiss(list: Element | null, index: number) {
  const next = list?.isConnected && index >= 0 ? (list.children[index] as HTMLElement | undefined) : undefined;
  const target = (next?.querySelector<HTMLElement>("h2, h3") ?? next) ?? document.querySelector<HTMLElement>("#main h1, h1");
  if (!target) return;
  if (!target.hasAttribute("tabindex")) target.tabIndex = -1;
  target.focus();
}
