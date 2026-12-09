import { HydrationBoundary } from "../../../../../query/HydrationBoundary";
import { FollowingPage } from "../../../../../client/follow-lists";
import { peoplePage } from "../../../../../server/people";

export default async function Page({ params }: { params: Promise<{ login: string }> }) {
  return <HydrationBoundary state={await peoplePage("profile", await params)}><FollowingPage /></HydrationBoundary>;
}
