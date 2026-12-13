import { SettingSwitch } from "@/shared/ui/instantSave";
import { useActivitySharing, useSaveActivitySharing } from "./api";

/**
 * Settings › Privacy (E30-S01): whether my friends see what I do in their feed. Joins to clubs that need approval or
 * an invite stay private unless I say so (E36-S04, U-20): those clubs chose to keep their members private.
 */
export function ActivitySharingForm() {
  const { data } = useActivitySharing();
  const save = useSaveActivitySharing();
  const sharing = data?.shareWithFriends ?? true;
  return (
    <div className="max-w-lg space-y-3">
      {/* errors: SettingSwitch says so, with Retry (SM-2) */}
      <SettingSwitch label="Share my activity with friends" checked={sharing} disabled={!data}
                     save={(on) => save.mutateAsync({ shareWithFriends: on })}
                     help="Your friends see in their feed when you join a club anyone can join, and your posts and events in public spaces. Members of your clubs see your posts there either way." />
      <div className="border-l-2 pl-4">
        {/* errors: SettingSwitch says so, with Retry (SM-2) */}
        <SettingSwitch label="Also when I join clubs that need approval or an invite" dim={!sharing}
                       checked={sharing && !!data?.shareClosedClubJoins} disabled={!data || !sharing}
                       save={(on) => /* errors: SettingSwitch, with Retry */ save.mutateAsync({ shareClosedClubJoins: on })}
                       help="Off by default: these clubs chose to keep their members private." />
      </div>
    </div>
  );
}
