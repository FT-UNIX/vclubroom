import { useQuery } from "@tanstack/react-query";
import { useMe } from "@/features/auth";
import { api } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";
import { Markdown } from "@/shared/ui/Markdown";
import type { NoteSection, ReleaseNotes as Notes } from "./api";
import { appVersion } from "./appVersion";

type Membership = components["schemas"]["MyClubMembership"];
const DAY_MS = 24 * 60 * 60_000;

/** Whether I own or help run a club: an owner, or a role beyond the system Member role. Same cache as Home's clubs. */
function useRunsAClub(enabled: boolean): boolean {
  // load-state: only picks which notes show; without it the owners' section stays hidden
  const { data } = useQuery({
    queryKey: ["me", "memberships"],
    queryFn: async () => ((await api.GET("/api/me/memberships")).data ?? []) as Membership[],
    enabled,
  });
  return (Array.isArray(data) ? data : []).some((club) => club.status === "ACTIVE" && (club.owner || club.roles?.some((role) => !role.system)));
}

/** AN-6: everyone's sections, plus owners' for owners and managers, plus admins' for admins. */
export function sectionsFor(sections: NoteSection[], { runsAClub, admin }: { runsAClub: boolean; admin: boolean }) {
  return sections.filter((s) => s.audience === "everyone" || !s.audience || (s.audience === "owners" && (runsAClub || admin)) || (s.audience === "admins" && admin));
}

/** JS-3, AN1-2: the top line, for topLineDays after the session end (when everyone logged in again). */
export function showsTopLine(notes: Notes, now: Date = new Date()): boolean {
  if (!notes.topLine || !notes.sessionsEndAt) return false;
  const end = new Date(notes.sessionsEndAt).getTime();
  return now.getTime() >= end && now.getTime() < end + (notes.topLineDays ?? 14) * DAY_MS;
}

/**
 * #1236 (AN-6, announce-1-5.md): the newest release's notes written for people, above the generated list, with only
 * the sections that concern me.
 */
export function ReleaseNotes({ notes }: { notes: Notes }) {
  const { data: me } = useMe();
  const runsAClub = useRunsAClub(!!me);
  const sections = sectionsFor(notes.sections ?? [], { runsAClub, admin: !!me?.admin });
  const title = notes.version ? appVersion(notes.version) : "What's new";
  return (
    <section aria-labelledby="release-notes" className="space-y-4 rounded-lg border p-4">
      <h2 id="release-notes" className="text-lg font-semibold">{title}</h2>
      {showsTopLine(notes) && <Markdown className="rounded-md bg-muted p-3 text-sm" headingsBelow={2}>{notes.topLine!}</Markdown>}
      {sections.map((section) => (
        <section key={`${section.audience}-${section.title}`} aria-label={section.title} className="space-y-2">
          <h3 className="text-base font-semibold">{section.title}</h3>
          <Items items={section.items} />
          {section.subsections?.map((sub) => (
            <div key={sub.title} className="space-y-1">
              <h4 className="text-sm font-semibold">{sub.title}</h4>
              <Items items={sub.items} />
            </div>
          ))}
        </section>
      ))}
    </section>
  );
}

function Items({ items }: { items?: string[] }) {
  if (!items?.length) return null;
  return (
    <ul className="list-disc space-y-1 pl-5 text-sm">
      {items.map((item, i) => <li key={i}><Markdown headingsBelow={4} className="[&_p]:inline">{item}</Markdown></li>)}
    </ul>
  );
}
