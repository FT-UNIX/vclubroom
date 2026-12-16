import { EventPage } from "../../../../client/event";
import { HydrationBoundary } from "../../../../query/HydrationBoundary";
import { eventPage } from "../../../../server/event";

/** PF-2 (#1734): the event, its club and who's coming, from the server; refused, the page says so as before. */
export default async function Page({ params }: { params: Promise<{ eventId: string }> }) {
  return <HydrationBoundary state={await eventPage((await params).eventId)}><EventPage /></HydrationBoundary>;
}
