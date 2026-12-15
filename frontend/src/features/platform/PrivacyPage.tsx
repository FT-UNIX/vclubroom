import { formatDate } from "@/shared/lib/dates";
// #1689 (WP-2): the renderer itself, not the lazy wrapper, so the server's HTML has the headings and lists, never
// raw "## …" for readers without JavaScript, the first paint and search engines
import { Markdown } from "@/shared/ui/MarkdownRenderer";
import { PageHeader } from "@/shared/ui/PageHeader";
import { BackTo } from "@/shared/ui/BackLink";
import { useMe } from "@/features/auth";
import { LAST_UPDATED, privacyMarkdown } from "./privacyText";

/**
 * /privacy (#1593, U-304 A): what Clubroom keeps, why, who sees it, for how long, and your rights. Public, one prose
 * column like /rules; the text lives in privacyText.ts, which shows only what's true in this release.
 */
export function PrivacyPage() {
  const { data: me } = useMe();
  return (
    <article className="mx-auto max-w-prose py-2">
      {me ? <BackTo to="/" label="Home" /> : <BackTo to="/login" label="Log in" />}
      <PageHeader title="Privacy at Clubroom" />
      <Markdown className="space-y-4 text-base [&_h2]:pt-4 [&_h2]:text-xl">{privacyMarkdown()}</Markdown>
      <p className="mt-6 text-sm text-muted-foreground">Last updated: {formatDate(LAST_UPDATED)}</p>
    </article>
  );
}
