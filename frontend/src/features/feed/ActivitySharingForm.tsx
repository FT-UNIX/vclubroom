import { Switch } from "@/shared/ui/switch";
import { useActivitySharing, useSaveActivitySharing } from "./api";
import { toastError } from "@/shared/ui/toastError";

/**
 * Settings › Privacy (E30-S01): whether my friends see what I do in their feed. Joins to clubs that need approval or
 * an invite stay private unless I say so (E36-S04, U-20): those clubs chose to keep their members private.
 */
export function ActivitySharingForm() {
  const { data } = useActivitySharing();
  const save = useSaveActivitySharing();
  const sharing = data?.shareWithFriends ?? true;
  // #1348: the failure names the switch
  const failed = (what: string) => (e: Error) => toastError(e, `save “${what}”`);
  return (
    <div className="max-w-lg space-y-3">
      <div className="space-y-1">
        <label className="flex items-center justify-between gap-4 text-sm">
          <span className="font-medium">Share my activity with friends</span>
          <Switch aria-label="Share my activity with friends" checked={sharing} disabled={!data || save.isPending}
                  onCheckedChange={(on) => save.mutate({ shareWithFriends: on }, { onError: failed("Share my activity with friends") })} />
        </label>
        <p className="text-sm text-muted-foreground">
          Your friends see in their feed when you join a club anyone can join, and your posts and events in public spaces. Members of your clubs see your posts there either way.
        </p>
      </div>
      <div className="space-y-1 border-l-2 pl-4">
        <label className="flex items-center justify-between gap-4 text-sm">
          <span className={sharing ? "font-medium" : "font-medium text-muted-foreground"}>Also when I join clubs that need approval or an invite</span>
          <Switch aria-label="Also when I join clubs that need approval or an invite" checked={sharing && !!data?.shareClosedClubJoins}
                  disabled={!data || !sharing || save.isPending}
                  onCheckedChange={(on) => save.mutate({ shareClosedClubJoins: on }, { onError: failed("Also when I join clubs that need approval or an invite") })} />
        </label>
        <p className="text-sm text-muted-foreground">Off by default: these clubs chose to keep their members private.</p>
      </div>
    </div>
  );
}
