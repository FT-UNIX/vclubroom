import { Switch } from "@/shared/ui/switch";
import { useMessagingSettings, useSaveMessagingSettings } from "./api";
import { toastError } from "@/shared/ui/toastError";

/** Settings › Messaging (E27-S02): friends can always message me; members of my clubs only when I allow it. */
export function MessagingSettingsForm() {
  const { data } = useMessagingSettings();
  const save = useSaveMessagingSettings();
  return (
    <div className="max-w-lg space-y-2">
      <label className="flex items-center justify-between gap-4 text-sm">
        <span>Also let members of my clubs message me</span>
        <Switch aria-label="Also let members of my clubs message me" checked={!!data?.fromClubMembers} disabled={!data || save.isPending}
                onCheckedChange={(on) => save.mutate(on, { onError: (e) => toastError(e, "save “Also let members of my clubs message me”") })} />
      </label>
      <p className="text-sm text-muted-foreground">Your friends can always message you. Blocking someone stops them, whatever this says.</p>
    </div>
  );
}
