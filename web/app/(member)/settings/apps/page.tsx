import type { Metadata } from "next";
import { docTitle } from "@/shared/lib/pageTitles";
import { sectionTitle } from "@/app/settings/sections";
import { ConnectedAppsSettings } from "../../../../client/settings-apps";

export const metadata: Metadata = { title: docTitle(sectionTitle("apps")) };   // PW-1: the SPA's words

export default function Page() {
  return <ConnectedAppsSettings />;
}
