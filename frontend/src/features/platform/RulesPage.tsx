import { useEffect } from "react";
import { dateNow, formatDate } from "@/shared/lib/dates";
import { useLocation } from "@/shared/navigation";
import { Markdown } from "@/shared/ui/Markdown";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Skeleton } from "@/shared/ui/skeleton";
import { useCommunityRules } from "./api";
import { BackTo } from "@/shared/ui/BackLink";
import { useMe } from "@/features/auth";

const WHAT_CHANGED = "what-changed";
const FRESH_DAYS = 14;

/**
 * /rules (E42-S09, E42-S10): the community rules, the newest version admins published. Public, one prose column; the
 * title is the shared page header, with when they last changed and, when the admin said, what changed.
 */
export function RulesPage() {
  const { data: rules, isError } = useCommunityRules();
  const { data: me } = useMe();
  const location = useLocation();
  // #1834: for 14 days after a change with a note, "What changed" is its own card above the rules (the notice links to
  // #what-changed); after that the note folds back into the header's line
  const fresh = !!rules?.note && dateNow().getTime() - Date.parse(rules.publishedAt) < FRESH_DAYS * 86_400_000;
  useEffect(() => {
    if (fresh && location.hash === `#${WHAT_CHANGED}`) document.getElementById(WHAT_CHANGED)?.focus();
  }, [fresh, location.hash]);
  return (
    <article className="mx-auto max-w-prose py-2">
      {/* public: logged out, Community isn't open to you, so back is the landing page */}
      {me ? <BackTo to="/community" label="Community" /> : <BackTo to="/" label="Home" />}
      <PageHeader title="Community rules" description={rules && (
        <>
          <span className="block">Last updated: {formatDate(rules.publishedAt)}</span>
          {rules.note && !fresh && <span className="mt-0.5 block"><span className="font-medium">What changed:</span> <span dir="auto">{rules.note}</span></span>}
        </>
      )} />
      {rules && fresh && (
        <section aria-labelledby={WHAT_CHANGED} className="mb-6 space-y-1 rounded-lg border bg-card p-4">
          <h2 id={WHAT_CHANGED} tabIndex={-1} className="scroll-mt-20 text-lg font-semibold outline-hidden">What changed</h2>
          <p className="text-sm text-muted-foreground">The Community rules changed on {formatDate(rules.publishedAt)}.</p>
          <p dir="auto" className="text-base whitespace-pre-wrap">{rules.note}</p>
        </section>
      )}
      {rules ? <Markdown className="space-y-4 text-base [&_h2]:pt-4 [&_h2]:text-xl">{rules.body}</Markdown>
        : isError ? <p role="alert" className="text-sm text-destructive">The rules didn't load. Try again in a moment.</p>
        : <div aria-busy="true" className="space-y-3"><Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-5/6" /><Skeleton className="h-4 w-2/3" /></div>}
    </article>
  );
}
