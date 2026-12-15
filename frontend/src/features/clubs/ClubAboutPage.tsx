import { ChevronRightIcon } from "lucide-react";
import { Link } from "@/shared/navigation";
import { useMemberSummary } from "@/features/membership";
import { formatDate } from "@/shared/lib/dates";
import { Badge } from "@/shared/ui/badge";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { Markdown } from "@/shared/ui/Markdown";
import { PersonLink } from "@/shared/ui/PersonLink";
import { useCurrentClub } from "./currentClub";

/** /c/:slug/about (E34-S04, U-08): what the club is, who runs it, and the way to its members and history. */
export function ClubAboutPage() {
  const club = useCurrentClub();
  const { data: summary } = useMemberSummary(club.id ?? "");
  const founded = club.eras?.[0]?.startedAt;
  const members = summary?.memberCount ?? 0;
  return (
    <div className="max-w-2xl space-y-8">
      <section aria-labelledby="about-heading" className="space-y-3">
        <h2 id="about-heading" className="font-display text-[1.75rem] leading-none font-normal">About</h2>
        {club.description ? <Markdown>{club.description}</Markdown> : <p className="text-sm text-muted-foreground">No description yet.</p>}
        <div className="flex flex-wrap gap-2">
          {club.category && <Badge variant="secondary">{club.category}</Badge>}
          {club.tags?.map((tag) => <Badge key={tag} variant="outline">#{tag}</Badge>)}
        </div>
        {founded && (
          <p className="font-mono text-xs text-muted-foreground">
            founded {formatDate(founded)}{(club.currentEra ?? 1) > 1 && ` · era ${club.currentEra}`}
          </p>
        )}
      </section>
      {!!summary?.owners?.length && (
        <section aria-labelledby="owners-heading" className="space-y-2">
          <h3 id="owners-heading" className="font-bold">Owners</h3>
          <ul className="space-y-2">
            {summary.owners.map((owner) => (
              <li key={owner.id} className="flex items-center gap-2 text-sm">
                <ClubAvatar name={owner.displayName ?? owner.login ?? ""} url={owner.avatarUrl} size="sm" />
                <PersonLink login={owner.login} name={owner.displayName} className="min-w-0 line-clamp-2 break-words font-semibold" />
                <span className="truncate text-muted-foreground">@{owner.login}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <ul className="divide-y rounded-xl border bg-card">
        <AboutLink to={`/c/${club.slug}/members`} title="Members" about={summary ? `${members} ${members === 1 ? "member" : "members"}` : "Everyone in the club"} />
        <AboutLink to={`/c/${club.slug}/history`} title="History" about="Eras, past members and archived posts" />
      </ul>
    </div>
  );
}

function AboutLink({ to, title, about }: { to: string; title: string; about: string }) {
  return (
    <li>
      <Link to={to} className="flex min-h-14 items-center gap-3 px-4 py-2 hover:bg-muted/50">
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">{title}</span>
          <span className="block text-[0.8125rem] text-muted-foreground">{about}</span>
        </span>
        <ChevronRightIcon aria-hidden="true" className="size-5 text-muted-foreground" />
      </Link>
    </li>
  );
}
