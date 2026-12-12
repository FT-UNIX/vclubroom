import type { Metadata } from "next";
import { NotificationSettings } from "../../../../client/settings-notifications";

export const metadata: Metadata = { title: "Notifications · Clubroom" };

export default function Page() {
  return <NotificationSettings />;
}
