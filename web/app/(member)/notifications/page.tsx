import type { Metadata } from "next";
import { NotificationsPage } from "../../../client/notifications";
import { HydrationBoundary } from "../../../query/HydrationBoundary";
import { notificationsPage } from "../../../server/notifications";

export const metadata: Metadata = { title: "Notifications · Clubroom" };

export default async function Page() {
  return <HydrationBoundary state={await notificationsPage()}><NotificationsPage /></HydrationBoundary>;
}
