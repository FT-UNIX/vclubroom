import { SettingSwitch } from "@/shared/ui/instantSave";
import { useMessagingSettings, useSaveMessagingSettings } from "./api";

/** Settings › Messaging (E27-S02): friends can always message me; members of my clubs only when I allow it. */
export function MessagingSettingsForm() {
  const { data } = useMessagingSettings();
  const save = useSaveMessagingSettings();
  return (
    <div className="max-w-lg">
      {/* errors: SettingSwitch says so, with Retry (SM-2) */}
      <SettingSwitch label="Also let members of my clubs message me" checked={!!data?.fromClubMembers} disabled={!data}
                     save={(on) => save.mutateAsync(on)}
                     help="Your friends can always message you. Blocking someone stops them, whatever this says." />
    </div>
  );
}
