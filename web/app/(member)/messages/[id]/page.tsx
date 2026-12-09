import { HydrationBoundary } from "../../../../query/HydrationBoundary";
import { ConversationPage } from "../../../../client/conversation";
import { peoplePage } from "../../../../server/people";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <HydrationBoundary state={await peoplePage("conversation", await params)}><ConversationPage /></HydrationBoundary>;
}
