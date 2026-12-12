import { HydrationBoundary } from "../../../../../query/HydrationBoundary";
import { CommunityThreadPage } from "../../../../../client/community-thread";
import { peoplePage } from "../../../../../server/people";

export default async function Page({ params }: { params: Promise<{ postId: string }> }) {
  return <HydrationBoundary state={await peoplePage("thread", await params)}><CommunityThreadPage /></HydrationBoundary>;
}
