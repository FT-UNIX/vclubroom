import { clubProfile } from "../../../../server/clubs";
import { clubImage, OG_SIZE, OG_TYPE, pictureData, shareCard } from "../../../../server/og";

// A club's share preview (E43-S04, NX-4): its picture on the night background, its name in Jersey 10, its category
// and size, the wordmark
export const alt = "The club's picture and name on Clubroom";
export const size = OG_SIZE;
export const contentType = OG_TYPE;

export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  const { club } = await clubProfile((await params).slug);
  if (!club) return shareCard();                                     // #1128: the site's card, nothing about a club
  const members = club.memberCount ?? 0;
  const details = [club.category, `${members} ${members === 1 ? "member" : "members"}`].filter(Boolean).join(" · ");
  return clubImage(club.name ?? "Clubroom", await pictureData(club.avatarUrl), details);
}
