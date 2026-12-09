import "server-only";
import { discoveryKeys, type PublicClub } from "@/features/discovery";
import { publicData, type PublicData } from "./public";

/**
 * A club's public profile from the shared copy (E43-S04). The page, its metadata and its preview image all ask for it:
 * 'use cache' answers them from one request to the API.
 */
export async function clubProfile(slug: string): Promise<{ data: PublicData | null; club?: PublicClub }> {
  const data = await publicData([[discoveryKeys.profile(slug), `/api/public/clubs/${encodeURIComponent(slug)}`]]);
  const club = data?.state.queries[0]?.state.data as PublicClub | undefined;
  return { data, club };
}
