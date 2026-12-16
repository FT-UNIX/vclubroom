import type { Metadata } from "next";
import { docTitle, PAGE_TITLES } from "@/shared/lib/pageTitles";
import { HydrationBoundary } from "../../../../query/HydrationBoundary";
import { ticket, ticketOf } from "../../../../server/support";
import { TicketPage } from "../../../../client/support-ticket";

/** RQ-6 (#1464): "{title} · Help & feedback · Clubroom", as the SPA's TicketPage; the area's name when it's refused. */
export async function generateMetadata({ params }: { params: Promise<{ number: string }> }): Promise<Metadata> {
  const found = await ticketOf(Number((await params).number));
  return { title: found?.title ? docTitle(found.title, PAGE_TITLES.support) : docTitle(PAGE_TITLES.support) };
}

export default async function Page({ params }: { params: Promise<{ number: string }> }) {
  return <HydrationBoundary state={await ticket(Number((await params).number))}><TicketPage /></HydrationBoundary>;
}
