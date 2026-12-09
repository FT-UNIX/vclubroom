import { HydrationBoundary } from "../../../../../query/HydrationBoundary";
import { MembersPage } from "../../../../../client/club-members";
import { clubPage } from "../../../../../server/club";

export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
  return <HydrationBoundary state={await clubPage((await params).slug, "members")}><MembersPage /></HydrationBoundary>;
}
