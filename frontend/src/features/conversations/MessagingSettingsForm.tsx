import { SettingSwitch } from "@/shared/ui/instantSave";
import { Skeleton } from "@/shared/ui/skeleton";
import { failedLoad } from "@/shared/ui/failedLoad";
import { useMessagingSettings, useSaveMessagingSettings } from "./api";

/** Settings › Messaging (E27-S02): friends can always message me; members of my clubs only when I allow it. */
export function MessagingSettingsForm() {
  const query = useMessagingSettings();
  const { data } = query;
  const save = useSaveMessagingSettings();
  // PV-1 (#1439): never a position the server didn't send: a skeleton while it loads, and a failure says so with Try again
  if (query.isPending) return <Skeleton aria-hidden="true" className="h-14 max-w-lg rounded-xl" />;
  const failed = failedLoad(query, "this setting", { compact: true });
  if (failed || !data) return failed;
  return (
    <div className="max-w-lg">
      {/* errors: SettingSwitch says so, with Retry (SM-2) */}
      <SettingSwitch label="Also let members of my clubs message me" checked={!!data.fromClubMembers}
                     save={(on) => save.mutateAsync(on)}
                     help="Your friends can always message you. Blocking someone stops them, whatever this says." />
    </div>
  );
}
