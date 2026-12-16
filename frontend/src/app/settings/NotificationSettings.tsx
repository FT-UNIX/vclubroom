import { useMe } from "@/features/auth";
import { MessageTextSwitch, PreferencesForm, PushDevices, ThisDeviceCard } from "@/features/notifications";
import { BusyBanner } from "@/features/presence";
import { PageHeader } from "@/shared/ui/PageHeader";

/** Settings › Notifications (PU-4): this device's push on top, then the preferences, message text and devices. */
export function NotificationSettings() {
  const { data: me } = useMe();
  return (
    <>
      <PageHeader section="Settings" title="Notification settings" description="Where each kind of news reaches you. Saved as you go. These apply everywhere in Clubroom." />
      <BusyBanner admin={!!me?.admin} />
      <div className="space-y-6">
        <ThisDeviceCard />
        <PreferencesForm />
        <MessageTextSwitch />
        <PushDevices />
      </div>
    </>
  );
}
