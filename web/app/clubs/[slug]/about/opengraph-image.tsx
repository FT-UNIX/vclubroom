import { clubProfile } from "../../../../server/clubs";
import { clubImage, OG_SIZE, OG_TYPE, pictureData } from "../../../../server/og";

// A club's share preview (E43-S04, NX-4): its picture on the night background, its name in Jersey 10, the wordmark
export const alt = "The club's picture and name on Clubroom";
export const size = OG_SIZE;
export const contentType = OG_TYPE;

export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  const { club } = await clubProfile((await params).slug);
  return clubImage(club?.name ?? "Clubroom", club ? await pictureData(club.avatarUrl) : null);
}
