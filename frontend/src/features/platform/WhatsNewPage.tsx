import { useEffect, useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useMe } from "@/features/auth";
import { api } from "@/shared/api/client";
import { formatDayMonthYear } from "@/shared/lib/dates";
import { useLocation, useNavigate } from "@/shared/navigation";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { ErrorState } from "@/shared/ui/ErrorState";
// #1689 (WP-2): the renderer itself, not the lazy wrapper, so the server's HTML has the headings and lists, never
// raw "## …" for readers without JavaScript, the first paint and search engines
import { Markdown } from "@/shared/ui/MarkdownRenderer";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Skeleton } from "@/shared/ui/skeleton";
import { Loading } from "@/shared/ui/Loading";
import { isolate } from "@/shared/lib/bidi";
import { type Release, useChangelog } from "./api";
import { type Audience, notesFor } from "./releaseNotes";
import { useJustAfterTheSwitch } from "./useJustAfterTheSwitch";

/** "1.5.0" from "v1.5.0" or "1.5.0". */
const bare = (version?: string | null) => version?.trim().replace(/^v/i, "") ?? "";
/** The anchor of a release: #v1-5-0. */
export const anchorOf = (version?: string | null) => `v${bare(version).replaceAll(".", "-")}`;
/** "linked work on the ticket page" → "Linked work on the ticket page". */
const sentence = (text = "") => text.charAt(0).toUpperCase() + text.slice(1);

/** AN-6b (U-283 A): who reads which section. Owners and managers: they own a club, or hold more than Member in one. */
function useAudiences(): Set<Audience> {
  const { data: me } = useMe();
  const { data: managesAClub = false } = useQuery({
    queryKey: ["me", "memberships"],
    queryFn: async () => (await api.GET("/api/me/memberships")).data ?? [],
    // #1677 review: by the membership's roles, as /api/me/memberships sends them (it has no permissions field)
    select: (clubs) => clubs.some((club) => club.owner || (club.roles ?? []).some((role) => role.name !== "Member")),
    enabled: !!me,
  });
  const audiences = new Set<Audience>(["everyone"]);
  if (managesAClub) audiences.add("owners");
  if (me?.admin) audiences.add("admins");
  return audiences;
}

/** AN-6c 3: the commits, folded under the notes, for developers. */
function EveryChange({ release }: { release: Release }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const count = release.sections?.reduce((n, s) => n + (s.changes?.length ?? 0), 0) ?? 0;
  if (count === 0) return null;
  return (
    <div className="space-y-2">
      {/* WN-1 (#1861): the toggle wraps at 200% rather than running past the page */}
      <Button variant="ghost" size="sm" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}
              className="h-auto min-h-8 max-w-full whitespace-normal text-start pointer-coarse:min-h-11">
        Every change in {bare(release.version)} ({count})
      </Button>
      {/* WN-3 (#1861): the panel is always there, hidden while closed, so aria-controls names something; its rows mount
          only when it opens */}
      <div id={id} hidden={!open} className="space-y-3 text-sm text-muted-foreground">
        {open && <>
          <p>For developers: the commits in this release.</p>
          {release.sections?.map((section) => (
            <section key={section.title} aria-label={isolate(section.title)}>
              <h4 className="mb-1 font-medium">{section.title}</h4>
              <ul className="space-y-1">
                {section.changes?.map((change, i) => (
                  <li key={i} className="flex flex-wrap items-center gap-2">
                    <span>{sentence(change.description)}</span>
                    {change.breaking && <Badge variant="destructive">Breaking</Badge>}
                    {change.scope && <span className="text-xs">{change.scope}</span>}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </>}
      </div>
    </div>
  );
}

function ReleaseSection({ release, current, audiences, loggedOutOnce }: { release: Release; current: boolean; audiences: Set<Audience>; loggedOutOnce: boolean }) {
  const notes = notesFor(release.version);
  const sections = notes?.sections.filter((s) => audiences.has(s.audience) && s.lines.length > 0) ?? [];
  return (
    <section aria-labelledby={anchorOf(release.version)} className="scroll-mt-20 space-y-4">
      {/* sticky under the top bar while its release scrolls */}
      <h2 id={anchorOf(release.version)} tabIndex={-1}
          className="sticky top-[var(--header-offset)] z-10 flex flex-wrap items-center gap-2 bg-background py-2 text-xl font-semibold outline-hidden">
        {bare(release.version)}{release.date && <> · {formatDayMonthYear(release.date)}</>}
        {current && <Badge variant="secondary">Running now</Badge>}
      </h2>
      {notes?.loggedOutOnce && loggedOutOnce && <Markdown className="text-base">{notes.loggedOutOnce}</Markdown>}
      {notes ? (
        <>
          {sections.map((section) => (
            <section key={section.audience} className="space-y-2">
              <h3 className="text-lg font-semibold">{section.title}</h3>
              <Markdown className="text-base">{section.lines.map((line) => `- ${line.md}`).join("\n")}</Markdown>
            </section>
          ))}
          {notes.renamed.length > 0 && (
            <section className="space-y-2">
              <h3 className="text-lg font-semibold">Some things have new names</h3>
              <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm">
                {notes.renamed.map((r) => (
                  <div key={r.from} className="contents">
                    <dt className="text-muted-foreground">{r.from}</dt>
                    <dd>{r.to}{r.where && <span className="text-muted-foreground"> ({r.where})</span>}</dd>
                  </div>
                ))}
              </dl>
            </section>
          )}
        </>
      ) : (
        <p>Small fixes and improvements.</p>
      )}
      <EveryChange release={release} />
    </section>
  );
}

/**
 * /whats-new (#1562, AN-6c): each release, newest first, with what changed for people (bundled notes, by who it's
 * for), then its commits folded for developers. /changelog redirects here. Public, like /status and /rules.
 */
export function WhatsNewPage() {
  const { data, isPending, isError, refetch, isRefetching } = useChangelog();
  const audiences = useAudiences();
  const location = useLocation();
  const navigate = useNavigate();
  // unreleased changes ("Coming in the next release") are for developers only
  const releases = (data?.releases ?? []).filter((r) => !!r.version);
  const justAfter = useJustAfterTheSwitch();                         // FD-1 (#1832): "Logged out once?" only for whom it concerns

  // Links in (AN-3's card, AN-4's post): /whats-new#v1-5-0 lands on that release's header, with focus there
  useEffect(() => {
    if (!location.hash || releases.length === 0) return;
    document.getElementById(location.hash.slice(1))?.focus();
  }, [location.hash, releases.length]);

  return (
    <div className="lg:grid lg:grid-cols-[10rem_minmax(0,45rem)] lg:justify-center lg:gap-10">
      {releases.length > 1 && (
        <nav aria-label="Releases" className="hidden lg:block">
          <ul className="sticky top-[calc(var(--header-offset)+1rem)] space-y-1 text-sm">
            {releases.map((r) => (
              <li key={r.version}>
                <a href={`#${anchorOf(r.version)}`} aria-current={location.hash === `#${anchorOf(r.version)}` ? "location" : undefined}
                   className="text-link underline-offset-4 hover:underline aria-[current]:font-semibold">{bare(r.version)}</a>
              </li>
            ))}
          </ul>
        </nav>
      )}
      <div className="min-w-0 space-y-8">
        <PageHeader title="What's new" />
        {releases.length > 1 && (
          // WN-1 (#1861): at 200% the select takes the line under its words, never wider than the page
          <label className="flex flex-wrap items-center gap-2 text-sm lg:hidden">
            Earlier releases
            <select className="min-h-11 w-full max-w-full rounded-md border bg-background px-2 py-1 sm:w-auto" value={location.hash.slice(1)}
                    onChange={(e) => navigate(`#${e.target.value}`)}>
              <option value="" disabled>Choose a release</option>
              {releases.map((r) => <option key={r.version} value={anchorOf(r.version)}>{bare(r.version)}</option>)}
            </select>
          </label>
        )}
        {/* KB-3: the skeleton says what's loading */}
        {isPending && <Loading label="Loading what's new…"><div className="space-y-3"><Skeleton className="h-7 w-48" />{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-4 w-full" />)}</div></Loading>}
        {isError && !data && <ErrorState what="what's new" onRetry={refetch} retrying={isRefetching} />}
        {data && releases.length === 0 && <p className="text-muted-foreground">Nothing here yet.</p>}
        {releases.map((release) => (
          <ReleaseSection key={release.version} release={release} current={bare(release.version) === bare(data?.current)} audiences={audiences}
                          loggedOutOnce={justAfter} />
        ))}
      </div>
    </div>
  );
}
