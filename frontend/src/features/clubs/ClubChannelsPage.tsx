import { SpaceSidebar } from "@/features/spaces";
import { useCurrentClub } from "./currentClub";
import { NoChannels } from "./NoChannels";

/** /c/:slug/channels (E34-S04, U-08): every space and channel you can read, unread ones marked. */
export function ClubChannelsPage() {
  const club = useCurrentClub();
  return (
    <div className="max-w-xl [&_a]:min-h-11 [&_nav]:mt-0">
      <h2 className="sr-only">Channels</h2>
      <SpaceSidebar clubId={club.id ?? ""} clubSlug={club.slug ?? ""} empty={<NoChannels club={club} />} />
    </div>
  );
}
