import { HydrationBoundary } from "@tanstack/react-query";
import { ClubGoalsPage } from "../../../../../client/club-goals";
import { clubPage } from "../../../../../server/club";

export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
  return <HydrationBoundary state={await clubPage((await params).slug, "goals")}><ClubGoalsPage /></HydrationBoundary>;
}
