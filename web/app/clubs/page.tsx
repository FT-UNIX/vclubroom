import { HydrationBoundary } from "../../query/HydrationBoundary";
import { directoryQuery, discoveryKeys, readFilters } from "@/features/discovery";
import { ClubDirectoryPage } from "../../client/club-directory";
import { pageMetadata, queryString, searchParamsOf } from "../../server/metadata";
import { publicData } from "../../server/public";

export const metadata = pageMetadata("Clubs", "Every club on campus: search by name, topic or tag, filter by category, and look back at archived clubs.");

/** /clubs (E43-S04): the categories and the asked-for page of clubs come with the HTML, from the shared copy. */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const filters = readFilters(await searchParamsOf(searchParams));
  const data = await publicData([
    [discoveryKeys.categories(), "/api/public/categories"],
    [discoveryKeys.directory(filters), `/api/public/clubs${queryString(directoryQuery(filters))}`],
  ]);
  return <HydrationBoundary state={data?.state}><ClubDirectoryPage /></HydrationBoundary>;
}
