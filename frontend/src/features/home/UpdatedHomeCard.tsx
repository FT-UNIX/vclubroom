import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMe } from "@/features/auth";
import { api } from "@/shared/api/client";
import { Link } from "@/shared/navigation";
import { Button, buttonVariants } from "@/shared/ui/button";
import { toastError } from "@/shared/ui/toastError";

/** Whether AN-3's card is due: an account from before the 1.5.0 cut that hasn't dismissed it (UC-1). */
export function useUpdateCardDue(): boolean {
  const { data: me } = useMe();
  return !!me?.updateCardDue;
}

/**
 * AN-3 (#1236 RD-5, LY-8's second card): "Clubroom has been updated", once per account after the first login on 1.5.0.
 * See what's new opens the 1.5.0 notes; only Dismiss hides it, everywhere (stored on the server).
 */
export function UpdatedHomeCard() {
  const queryClient = useQueryClient();
  const dismiss = useMutation({
    mutationFn: async () => { await api.POST("/api/me/update-card/dismiss"); },
    onMutate: () => {
      const before = queryClient.getQueryData(["me"]);
      queryClient.setQueryData(["me"], (me: object | null | undefined) => (me ? { ...me, updateCardDue: false } : me));
      return { before };
    },
    onError: (error, _vars, context) => {
      queryClient.setQueryData(["me"], context?.before);                      // it comes back, with why
      toastError(error, "dismiss the card");
    },
  });
  return (
    <section aria-labelledby="updated-card-title" className="space-y-2 rounded-xl border bg-card px-4 py-3 text-sm">
      <h2 id="updated-card-title" className="font-semibold">Clubroom has been updated</h2>
      <p>A new Home, notifications on your phone, and clearer messages when something goes wrong.</p>
      <div className="flex flex-wrap gap-2">
        <Link to="/whats-new#v1-5-0" className={buttonVariants({ size: "sm" })}>See what's new</Link>
        <Button variant="outline" size="sm" busy={dismiss.isPending} onClick={() => dismiss.mutate()}>Dismiss</Button>
      </div>
    </section>
  );
}
