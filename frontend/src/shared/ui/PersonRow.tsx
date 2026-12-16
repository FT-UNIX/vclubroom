import type { ReactNode } from "react";
import { Link } from "@/shared/navigation";
import { cn } from "@/shared/lib/utils";

/**
 * One person in a list (E59-S02 design review): the same row on every People tab. Picture, then the name (to the
 * profile), @login in muted mono from sm up, tags; under it one muted line (a custom status, presence, or when a
 * request was sent); actions at the end. 40 px picture, same padding everywhere.
 */
export function PersonRow({ avatar, name, login, tags, hint, line, wrapLine = false, actions, actionsBelow = false, className }: {
  avatar: ReactNode; name: string; login?: string; tags?: ReactNode;
  /** A relationship hint ("Follows you"): plain muted text, not a label. After the name from sm up; leads line 2 on phones. */
  hint?: string;
  line?: ReactNode;
  /** Let the line take two lines instead of cutting it (a request's shared clubs). */
  wrapLine?: boolean;
  actions?: ReactNode;
  /** On phones, put the actions on their own line under the text (more than one wide button, as in Discover). */
  actionsBelow?: boolean;
  className?: string;
}) {
  // On phones the name gets line 1 to itself; the tags lead line 2, so a long tag never squeezes the name away.
  const hasTags = !!tags;
  return (
    // LT-8 (PT-8b, #1722): at large text the row stacks: the name takes the width beside the avatar, the actions go under it
    <li className={cn("flex items-center gap-x-3 gap-y-2 px-3 py-2.5 sm:px-4 max-lg:large-text:flex-wrap", actionsBelow && "max-sm:flex-wrap", className)}>
      {avatar}
      <span className="min-w-0 flex-1 max-lg:large-text:basis-[calc(100%-40px-0.75rem)]">
        <span className="flex min-w-0 items-baseline gap-1.5 max-lg:large-text:flex-wrap">
          {login ? <Link to={`/u/${login}`} className="line-clamp-2 break-words font-semibold hover:underline large-text:line-clamp-3">{name}</Link> : <span className="line-clamp-2 break-words font-semibold large-text:line-clamp-3">{name}</span>}
          {login && <span className="hidden shrink-0 truncate font-mono text-xs text-muted-foreground sm:inline">@{login}</span>}
          {hasTags && <span className="hidden shrink-0 items-baseline gap-1.5 empty:hidden sm:flex">{tags}</span>}
          {hint && <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline"><span aria-hidden="true">· </span><span>{hint}</span></span>}
        </span>
        {(line || hasTags || hint) && (
          // With a hint on a phone, line 2 runs as text and may take two lines, so the status isn't cut to "…" (E59-S03).
          <span className={cn("min-w-0 text-sm text-muted-foreground", !line && "sm:hidden",
                              hint ? "max-sm:line-clamp-2 sm:flex sm:items-baseline sm:gap-1.5" : "flex items-baseline gap-1.5")}>
            {hasTags && <span className={cn("shrink-0 items-baseline gap-1.5 empty:hidden sm:hidden", hint ? "mr-1.5 inline-flex" : "flex")}>{tags}</span>}
            {hint && <span className="text-xs sm:hidden"><span>{hint}</span>{line && <span aria-hidden="true"> · </span>}</span>}
            {line && <span className={cn(wrapLine ? "line-clamp-2" : hint ? "sm:min-w-0 sm:truncate" : "min-w-0 truncate")}>{line}</span>}
          </span>
        )}
      </span>
      {actionsBelow ? <span className="flex justify-end gap-1.5 max-sm:basis-full max-sm:flex-wrap max-sm:pl-13">{actions}</span> : actions}
    </li>
  );
}
