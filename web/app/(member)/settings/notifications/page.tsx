import type { Metadata } from "next";
import { docTitle } from "@/shared/lib/pageTitles";
import { sectionTitle } from "@/app/settings/sections";
import { NotificationSettings } from "../../../../client/settings-notifications";

export const metadata: Metadata = { title: docTitle(sectionTitle("notifications")) };   // PW-1: the SPA's words

export default function Page() {
  return <NotificationSettings />;
}
