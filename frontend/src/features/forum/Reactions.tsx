import { ReactionBar } from "@/shared/ui/ReactionBar";
import { type ReactionTarget, useReactionOptions, useToggleReaction } from "./api";
import { toastError } from "@/shared/ui/toastError";

/**
 * The emoji under a post or a comment (E32-S04: any emoji). The server's quick picks come first; older reactions were
 * migrated to their emoji.
 */
export function Reactions({ target, counts, mine, readOnly }: {
  target: ReactionTarget;
  counts?: Record<string, number>;
  mine?: string[];
  readOnly?: boolean;
}) {
  // load-state: picker options
  const { data: options = [] } = useReactionOptions();
  const toggle = useToggleReaction(target);
  const quick = options.map((o) => o.emoji ?? "").filter(Boolean);
  return (
    <ReactionBar counts={counts} mine={mine} readOnly={readOnly} quick={quick.length ? quick : undefined}
                 onToggle={(emoji, add) => toggle.mutate({ code: emoji, add }, { onError: (error) => toastError(error, add ? "add the reaction" : "remove the reaction") })} />
  );
}
