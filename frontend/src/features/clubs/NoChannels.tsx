import { MessagesSquareIcon } from "lucide-react";
import { JoinButton, useMyMembership } from "@/features/membership";
import { EmptyState } from "@/shared/ui/EmptyState";
import type { Club } from "./api";

/**
 * VC-1 (club-management.md): what the Channels tab and the channel sidebar say when nothing is readable, never a
 * blank. An Ask to join or invite-only club opens no space to outsiders (#414, U-288 A); a member may be in none of
 * the groups every space is limited to.
 */
export function NoChannels({ club }: { club: Club }) {
  const { data: membership } = useMyMembership(club.id ?? "");
  if (membership?.member) {
    return <EmptyState icon={MessagesSquareIcon} title="No channels for you yet."
                       description="This club's channels are for some groups only. Ask an owner if you should be in one." />;
  }
  return (
    <EmptyState icon={MessagesSquareIcon} title={`${club.name ?? "This club"}'s chat is for members.`} description="Join to read and write."
                action={<JoinButton club={{ id: club.id ?? "", name: club.name ?? "", status: club.status ?? "", joinPolicy: club.joinPolicy ?? "", slug: club.slug, hidden: club.hidden }} />} />
  );
}
