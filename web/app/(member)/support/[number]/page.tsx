import type { Metadata } from "next";
import { HydrationBoundary } from "../../../../query/HydrationBoundary";
import { ticket } from "../../../../server/support";
import { TicketPage } from "../../../../client/support-ticket";

export const metadata: Metadata = { title: "Help & feedback · Clubroom" };

export default async function Page({ params }: { params: Promise<{ number: string }> }) {
  return <HydrationBoundary state={await ticket(Number((await params).number))}><TicketPage /></HydrationBoundary>;
}
