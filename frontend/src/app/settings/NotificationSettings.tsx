import { useMe } from "@/features/auth";
import { MessageTextSwitch, PreferencesForm, PushDevices, QuietHoursCard, ThisDeviceCard } from "@/features/notifications";
import { BusyBanner } from "@/features/presence";
import { PageHeader } from "@/shared/ui/PageHeader";

/**
 * Settings › Notifications (PU-4): this device's push on top, the devices that get push, quiet hours (QH-1: its own
 * section above the groups, after the devices), then the preferences and message text.
 */
export function NotificationSettings() {
  const { data: me } = useMe();
  return (
    <>
      <PageHeader section="Settings" title="Notification settings" description="Where each kind of news reaches you. Saved as you go. These apply everywhere in Clubroom." />
      <BusyBanner admin={!!me?.admin} />
      <div className="space-y-6">
        <ThisDeviceCard />
        <PushDevices />
        <QuietHoursCard />
        <PreferencesForm />
        <MessageTextSwitch />
      </div>
    </>
  );
}
