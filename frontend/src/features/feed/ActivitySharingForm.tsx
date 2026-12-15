import { SettingSwitch } from "@/shared/ui/instantSave";
import { Skeleton } from "@/shared/ui/skeleton";
import { failedLoad } from "@/shared/ui/failedLoad";
import { useActivitySharing, useSaveActivitySharing } from "./api";

/**
 * Settings › Privacy (E30-S01): whether my friends see what I do in their feed. Joins to clubs that need approval or
 * an invite stay private unless I say so (E36-S04, U-20): those clubs chose to keep their members private.
 */
export function ActivitySharingForm() {
  const query = useActivitySharing();
  const { data } = query;
  const save = useSaveActivitySharing();
  // PV-1 (#1439): never a position the server didn't send: a skeleton while it loads, and a failure says so with Try again
  if (query.isPending) return <Skeleton aria-hidden="true" className="h-36 max-w-lg rounded-xl" />;
  const failed = failedLoad(query, "this setting", { compact: true });
  if (failed || !data) return failed;
  const sharing = !!data.shareWithFriends;
  return (
    <div className="max-w-lg space-y-3">
      {/* errors: SettingSwitch says so, with Retry (SM-2) */}
      <SettingSwitch label="Share my activity with friends" checked={sharing}
                     save={(on) => save.mutateAsync({ shareWithFriends: on })}
                     help="Your friends see in their feed when you join a club anyone can join, and your posts and events in public spaces. Members of your clubs see your posts there either way." />
      <div className="border-l-2 pl-4">
        {/* errors: SettingSwitch says so, with Retry (SM-2) */}
        <SettingSwitch label="Also when I join clubs that need approval or an invite" dim={!sharing}
                       checked={sharing && !!data.shareClosedClubJoins} disabled={!sharing}
                       save={(on) => /* errors: SettingSwitch, with Retry */ save.mutateAsync({ shareClosedClubJoins: on })}
                       help="Off by default: these clubs chose to keep their members private." />
      </div>
    </div>
  );
}
