import { HydrationBoundary } from "@tanstack/react-query";
import { PeoplePage } from "../../../../client/people";
import { peoplePage } from "../../../../server/people";

export default async function Page() {
  return <HydrationBoundary state={await peoplePage("people", undefined)}><PeoplePage /></HydrationBoundary>;
}
