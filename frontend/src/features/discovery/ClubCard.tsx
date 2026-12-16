import { useId } from "react";
import { UsersIcon } from "lucide-react";
import { Link } from "@/shared/navigation";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { StatusBadge } from "@/shared/ui/StatusBadge";
import type { ClubCardData } from "./api";

/** One club in a grid (landing page, directory). The whole card links to the public profile. */
export function ClubCard({ club }: { club: ClubCardData }) {
  const members = club.memberCount ?? 0;
  const id = useId();
  return (
    // R7F-25: the link is named by the club's name; category, tagline and members are its description
    <Link
      to={`/clubs/${club.slug}/about`}
      aria-labelledby={`${id}-name`}
      aria-describedby={[`${id}-category`, club.tagline && `${id}-tagline`, `${id}-members`].filter(Boolean).join(" ")}
      className="group flex h-full flex-col gap-3 rounded-xl border bg-card p-4 text-card-foreground transition-colors outline-hidden hover:border-primary/50 hover:bg-accent/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring"
    >
      <div className="flex items-center gap-3">
        {/* Decorative: the name follows, so screen readers announce "Chess Club…", not "CC Chess Club…". */}
        <span aria-hidden="true"><ClubAvatar name={club.name ?? ""} url={club.avatarUrl} size="lg" shape="square" /></span>
        <div className="min-w-0 flex-1">
          <h3 id={`${id}-name`} translate="no" className="line-clamp-2 font-medium break-words group-hover:text-primary large-text:line-clamp-3">{club.name}</h3>
          <p id={`${id}-category`} className="text-xs text-muted-foreground">{club.category}</p>
        </div>
        {club.status === "ARCHIVED" && <StatusBadge status="ARCHIVED" />}
      </div>
      {club.tagline && <p id={`${id}-tagline`} dir="auto" className="line-clamp-2 text-sm text-muted-foreground">{club.tagline}</p>}
      <p id={`${id}-members`} className="mt-auto flex items-center gap-1.5 text-xs text-muted-foreground">
        <UsersIcon className="size-3.5" aria-hidden="true" />
        {members} {members === 1 ? "member" : "members"}
      </p>
    </Link>
  );
}
