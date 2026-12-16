import type { Metadata } from "next";
import { docTitle, PAGE_TITLES } from "@/shared/lib/pageTitles";
import { NewTicketPage } from "../../../../client/support-new";

export const metadata: Metadata = { title: docTitle(PAGE_TITLES.newRequest, PAGE_TITLES.support) };   // RQ-6 (#1464)

export default function Page() {
  return <NewTicketPage />;
}
