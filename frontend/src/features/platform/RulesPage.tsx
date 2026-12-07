import { Markdown } from "@/shared/ui/Markdown";
import { PageHeader } from "@/shared/ui/PageHeader";
import rules from "./community-rules.md?raw";

/** The approved text (community-rules.md, kept word for word) split for the page: its title and "Last updated" line go up top. */
export function splitRules(text: string): { title: string; updated: string | null; body: string } {
  const lines = text.split("\n");
  const title = lines[0]?.startsWith("# ") ? lines.shift()!.slice(2).trim() : "Community rules";
  const updatedAt = lines.findIndex((l) => /^\*Last updated: .*\*$/.test(l.trim()));
  const updated = updatedAt >= 0 ? lines.splice(updatedAt, 1)[0]!.trim().slice(1, -1) : null;
  return { title, updated, body: lines.join("\n").trim() };
}

/**
 * /rules (E42-S09): the community rules, as the owner approved them. Public, in the normal layout, one prose column; the
 * title is the shared page header (like every page), with when they last changed under it. The staff address becomes a
 * mailto link (GitHub-flavoured Markdown links emails).
 */
export function RulesPage() {
  const { title, updated, body } = splitRules(rules);
  return (
    <article className="mx-auto max-w-prose py-2">
      <PageHeader title={title} description={updated} />
      <Markdown className="space-y-4 text-base [&_h2]:pt-4 [&_h2]:text-xl">{body}</Markdown>
    </article>
  );
}
