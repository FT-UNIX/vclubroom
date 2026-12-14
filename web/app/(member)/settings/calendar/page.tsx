import type { Metadata } from "next";
import { docTitle } from "@/shared/lib/pageTitles";
import { sectionTitle } from "@/app/settings/sections";
import { CalendarSettings } from "../../../../client/settings-calendar";

export const metadata: Metadata = { title: docTitle(sectionTitle("calendar")) };   // PW-1: the SPA's words

export default function Page() {
  return <CalendarSettings />;
}
