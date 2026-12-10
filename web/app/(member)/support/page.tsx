import type { Metadata } from "next";
import { HydrationBoundary } from "../../../query/HydrationBoundary";
import { myTickets } from "../../../server/support";
import { SupportPage } from "../../../client/support-list";

export const metadata: Metadata = { title: "Help & feedback · Clubroom" };

export default async function Page() {
  return <HydrationBoundary state={await myTickets()}><SupportPage /></HydrationBoundary>;
}
