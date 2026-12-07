import { Markdown } from "@/shared/ui/Markdown";
import rules from "./community-rules.md?raw";

/**
 * /rules (E42-S09): the community rules, as the owner approved them (community-rules.md, word for word). Public, in the
 * normal layout, one prose column. The staff address becomes a mailto link (GitHub-flavoured Markdown links emails).
 */
export function RulesPage() {
  return (
    <article className="mx-auto max-w-prose py-2">
      <Markdown className="space-y-4 text-base [&_h1]:text-3xl [&_h1]:font-extrabold [&_h2]:pt-4 [&_h2]:text-xl [&_em]:text-muted-foreground">
        {rules}
      </Markdown>
    </article>
  );
}
