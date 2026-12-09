import type { Metadata } from "next";
import { NotificationsPage } from "../../../client/notifications";

export const metadata: Metadata = { title: "Notifications · Clubroom" };

export default function Page() {
  return <NotificationsPage />;
}
