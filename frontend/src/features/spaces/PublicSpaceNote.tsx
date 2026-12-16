import { EyeIcon, XIcon } from "lucide-react";
import { isolate } from "@/shared/lib/bidi";
import { useEffect, useState } from "react";
import { useMe } from "@/features/auth";
import { can, JoinButton, useMyMembership } from "@/features/membership";
import { Link } from "@/shared/navigation";

type Club = { id?: string; slug?: string; name?: string; status?: string; joinPolicy?: string; hidden?: boolean };

const key = (person: string, spaceId: string) => `clubroom:u:${person}:public-note.${spaceId}`;
function dismissed(person: string | undefined, spaceId: string | undefined) {
  try { return !!person && !!spaceId && localStorage.getItem(key(person, spaceId)) === "1"; } catch { return false; }
}

/**
 * #1341 (OW-2, OD-2): a space open to everyone says so, once per person until dismissed. Its owners and space
 * managers read "Anyone logged in to Clubroom can read Lounge." with Change who can read; visitors read that they're
 * reading as a visitor, with Join. Members who can't change it see nothing.
 */
export function PublicSpaceNote({ club, spaceId, readLevel, channelName }: {
  club: Club; spaceId?: string; readLevel?: string; channelName?: string;
}) {
  const { data: me } = useMe();
  const { data: membership } = useMyMembership(club.id ?? "", !!club.id);
  // F1341-1 (HY-1): read after hydration, so the server's HTML and the first render agree
  const [hidden, setHidden] = useState(true);
  useEffect(() => setHidden(dismissed(me?.id, spaceId)), [me?.id, spaceId]);
  if (readLevel !== "PUBLIC" || !me || !membership || hidden) return null;
  const manager = membership.owner || can(membership, "SPACE_MANAGE");
  const visitor = !membership.member;
  if (!manager && !visitor) return null;
  const dismiss = () => {
    try { if (spaceId) localStorage.setItem(key(me.id ?? "", spaceId), "1"); } catch { /* shown again next time */ }
    setHidden(true);
  };
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
      <EyeIcon aria-hidden="true" className="size-4 shrink-0" />
      {manager ? (
        <>
          <span>Anyone logged in to Clubroom can read {isolate(channelName)}.</span>
          {club.slug && <Link to={`/c/${club.slug}/settings/spaces?edit=${spaceId}&focus=read`} className="font-medium text-link underline underline-offset-4">Change who can read</Link>}
        </>
      ) : (
        <>
          <span>You're reading as a visitor. Join <bdi translate="no">{club.name}</bdi> to write here.</span>
          <JoinButton club={{ id: club.id ?? "", name: club.name ?? "", status: club.status ?? "", joinPolicy: club.joinPolicy ?? "", slug: club.slug, hidden: club.hidden }} />
        </>
      )}
      <button type="button" aria-label="Dismiss" onClick={dismiss}
              className="ml-auto inline-flex size-7 pointer-coarse:size-11 items-center justify-center rounded-md hover:bg-muted focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring outline-hidden">
        <XIcon aria-hidden="true" className="size-4" />
      </button>
    </div>
  );
}
