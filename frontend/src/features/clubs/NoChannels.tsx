import { MessagesSquareIcon } from "lucide-react";
import { JoinButton, useMyMembership } from "@/features/membership";
import { EmptyState } from "@/shared/ui/EmptyState";
import type { Club } from "./api";
import { isolate } from "@/shared/lib/bidi";

/**
 * VC-1 (club-management.md): what the Channels tab and the channel sidebar say when nothing is readable, never a
 * blank. An Ask to join or invite-only club opens no space to outsiders (#414, U-288 A); a member may be in none of
 * the groups every space is limited to.
 */
export function NoChannels({ club, compact = false }: {
  club: Club;
  /** FVC-1: the laptop rail, beside the header's Join: two quiet lines, no icon and no button. */
  compact?: boolean;
}) {
  const { data: membership } = useMyMembership(club.id ?? "");
  if (compact) {
    const [title, line] = membership?.member
      ? ["No channels for you yet.", "This club's channels are for some groups only. Ask an owner if you should be in one."]
      : [`${isolate(club.name ?? "This club")}'s chat is for members.`, "Join to read and write."];
    return (
      <div className="mt-4 space-y-1 px-3 text-sm">
        <p className="font-medium">{title}</p>
        <p className="text-muted-foreground">{line}</p>
      </div>
    );
  }
  if (membership?.member) {
    return <EmptyState icon={MessagesSquareIcon} title="No channels for you yet."
                       description="This club's channels are for some groups only. Ask an owner if you should be in one." />;
  }
  return (
    <EmptyState icon={MessagesSquareIcon} title={`${isolate(club.name ?? "This club")}'s chat is for members.`} description="Join to read and write."
                action={<JoinButton club={{ id: club.id ?? "", name: club.name ?? "", status: club.status ?? "", joinPolicy: club.joinPolicy ?? "", slug: club.slug, hidden: club.hidden }} />} />
  );
}
