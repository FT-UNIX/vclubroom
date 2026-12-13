import { useMutation, useQueryClient } from "@tanstack/react-query";
import { SparklesIcon } from "lucide-react";
import { useMe } from "@/features/auth";
import { api } from "@/shared/api/client";
import { Link } from "@/shared/navigation";
import { Button, buttonVariants } from "@/shared/ui/button";
import { useAnnouncement } from "./announcement";
import { useState } from "react";

/**
 * The release AN-3 announces to this account: the announced version once its cut has passed, and only to accounts
 * created before it (UC-1: a newer one never knew the old Clubroom). Without createdAt, nothing.
 */
function useAnnouncedVersion(createdAt: string | undefined, now: Date = new Date()): string | null {
  const announcement = useAnnouncement();
  if (!announcement?.version || !announcement.cutAt || new Date(announcement.cutAt) > now) return null;
  if (!createdAt || new Date(createdAt) >= new Date(announcement.cutAt)) return null;
  return announcement.version;
}

/**
 * #1236 AN-3: whether Home's "Clubroom has been updated" card applies: logged in, after the cut, and this account
 * hasn't seen it for this version yet (/api/me's updateCardSeen). For HomeCards' "updated" place (LY-8).
 */
export function useUpdateCardApplies(): boolean {
  const { data: me } = useMe();
  const version = useAnnouncedVersion(me?.createdAt);
  return !!me && !!version && me.updateCardSeen !== version;
}

/**
 * #1236 AN-3: once per account. Dismiss or See what's new hides it at once, here and on the account's other devices
 * (POST /api/me/update-card-seen); if that fails it shows again on the next visit.
 */
export function UpdateCard() {
  const queryClient = useQueryClient();
  const { data: me } = useMe();
  const version = useAnnouncedVersion(me?.createdAt);
  const seen = useMutation({
    mutationFn: async (v: string) => { await api.POST("/api/me/update-card-seen", { body: { version: v } }); },
    onMutate: (v) => { if (me) queryClient.setQueryData(["me"], { ...me, updateCardSeen: v }); },
  });
  const [gone, setGone] = useState(false);                   // hidden at once, before the request (and its cache) answers
  if (gone || !me || !version || me.updateCardSeen === version) return null;
  // errors: seen.mutate() may fail quietly: the card is hidden already (onMutate) and shows again next visit
  const markSeen = () => { setGone(true); seen.mutate(version); };
  const dismiss = () => {
    markSeen();
    document.getElementById("home-title")?.focus();          // UC-2: not lost to the page's top once the card goes
  };
  return (
    <section aria-labelledby="update-card-title" className="max-w-2xl rounded-xl border bg-card p-4">
      <div className="flex items-start gap-3">
        <SparklesIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1 space-y-3">
          <div>
            <h2 id="update-card-title" className="font-semibold">Clubroom has been updated</h2>
            <p className="text-sm text-muted-foreground">A new Home, notifications on your phone, and clearer messages when something goes wrong.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link to="/changelog" onClick={markSeen} className={buttonVariants({ size: "sm" })}>See what's new</Link>
            <Button variant="ghost" size="sm" onClick={dismiss}>Dismiss</Button>
          </div>
        </div>
      </div>
    </section>
  );
}
