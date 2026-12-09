import { HydrationBoundary } from "../../query/HydrationBoundary";
import { platformKeys } from "@/features/platform";
import { RulesPage } from "../../client/rules";
import { pageMetadata } from "../../server/metadata";
import { publicData } from "../../server/public";

export const metadata = pageMetadata("Community rules", "How we treat each other on Clubroom: the rules every club and member follows.");

/** /rules (E43-S04): the rules come with the HTML; publishing a new version refreshes the shared copy at once. */
export default async function Page() {
  const data = await publicData([[platformKeys.rules, "/api/public/community-rules"]]);
  return <HydrationBoundary state={data?.state}><RulesPage /></HydrationBoundary>;
}
