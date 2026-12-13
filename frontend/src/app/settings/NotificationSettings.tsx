import { PreferencesForm } from "@/features/notifications";
import { BusyBanner } from "@/features/presence";
import { PageHeader } from "@/shared/ui/PageHeader";

export function NotificationSettings() {
  return (
    <>
      <PageHeader title="Notifications" description="Where each kind of news reaches you. Saved as you go. These apply everywhere in Clubroom." />
      <BusyBanner />
      <PreferencesForm />
    </>
  );
}
