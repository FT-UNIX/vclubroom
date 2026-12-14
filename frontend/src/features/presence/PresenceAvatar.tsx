import type { ReactNode } from "react";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import type { Presence } from "./api";
import { CustomStatus, PresenceDot, presenceLabel } from "./PresenceDot";

/** A person's picture with their presence badge, when it's visible to me (E59-S01/S02). */
export function PresenceAvatar({ name, url, presence, size = 40, withLine = false }: {
  name: string; url?: string | null; presence?: Presence; size?: number;
  /** R7F-19: presenceLine(presence) is shown under the name; the dot stays silent when that line is the presence word. */
  withLine?: boolean;
}) {
  return (
    <span style={{ width: size, height: size }} className="relative inline-flex shrink-0 [&>[data-slot=avatar]]:size-full">
      <ClubAvatar name={name} url={url} />
      {presence && <PresenceDot presence={presence} silent={withLine && !(presence.text || presence.emoji)} className="absolute -right-0.5 -bottom-0.5 size-3" />}
    </span>
  );
}

/** The line under a name: their custom status if they set one, else the presence word, else nothing (presence hidden). */
export function presenceLine(presence?: Presence): ReactNode {
  if (!presence) return null;
  return presence.text || presence.emoji ? <CustomStatus presence={presence} className="text-sm" /> : presenceLabel(presence);
}
