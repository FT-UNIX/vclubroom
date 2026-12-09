import { HydrationBoundary } from "../../../../query/HydrationBoundary";
import { ClubHome } from "../../../../client/club-home";
import { clubPage } from "../../../../server/club";

export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
  return <HydrationBoundary state={await clubPage((await params).slug, "home")}><ClubHome /></HydrationBoundary>;
}
