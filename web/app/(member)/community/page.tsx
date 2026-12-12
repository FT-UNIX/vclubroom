import { HydrationBoundary } from "../../../query/HydrationBoundary";
import { CommunityPage } from "../../../client/community";
import { peoplePage } from "../../../server/people";

export default async function Page() {
  return <HydrationBoundary state={await peoplePage("community", undefined)}><CommunityPage /></HydrationBoundary>;
}
