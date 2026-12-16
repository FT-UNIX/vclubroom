import type { Metadata } from "next";
import { docTitle, PAGE_TITLES } from "@/shared/lib/pageTitles";
import { HydrationBoundary } from "../../../query/HydrationBoundary";
import { myTickets } from "../../../server/support";
import { SupportPage } from "../../../client/support-list";

export const metadata: Metadata = { title: docTitle(PAGE_TITLES.support) };

export default async function Page() {
  return <HydrationBoundary state={await myTickets()}><SupportPage /></HydrationBoundary>;
}
