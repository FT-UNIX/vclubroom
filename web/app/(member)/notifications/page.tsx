import type { Metadata } from "next";
import { docTitle, PAGE_TITLES } from "@/shared/lib/pageTitles";
import { NotificationsPage } from "../../../client/notifications";
import { HydrationBoundary } from "../../../query/HydrationBoundary";
import { notificationsPage } from "../../../server/notifications";

export const metadata: Metadata = { title: docTitle(PAGE_TITLES.notifications) };

export default async function Page() {
  return <HydrationBoundary state={await notificationsPage()}><NotificationsPage /></HydrationBoundary>;
}
