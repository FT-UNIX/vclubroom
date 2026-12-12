import { HydrationBoundary } from "../../../../query/HydrationBoundary";
import { ProfilePage } from "../../../../client/profile";
import { peoplePage } from "../../../../server/people";

export default async function Page({ params }: { params: Promise<{ login: string }> }) {
  return <HydrationBoundary state={await peoplePage("profile", await params)}><ProfilePage /></HydrationBoundary>;
}
