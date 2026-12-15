import { cn } from "@/shared/lib/utils";
import { HIT_AREA_44 } from "@/shared/ui/hitArea";
import { type ReactNode, useState } from "react";
import { Button } from "@/shared/ui/button";
import { useBlockedIds } from "./blocks";

/**
 * E25-S01: what someone I blocked wrote, collapsed to one line for me ("Show" opens it). Nothing changes for anyone
 * else, and the author isn't told.
 */
export function BlockedContent({ authorId, blocked: flagged = false, kind, listItem = false, children }: {
  authorId?: string; kind: "post" | "comment" | "reply" | "message";
  /** The server already knows (#1203, a group's messages): collapsed whatever my block list says. */
  blocked?: boolean;
  /** Inside a list (E58-S01, a chat's messages): the line stands in for an `<li>`. */
  listItem?: boolean;
  children: ReactNode;
}) {
  const blocked = useBlockedIds();
  const [shown, setShown] = useState(false);
  if (shown || !(flagged || (authorId && blocked.has(authorId)))) return <>{children}</>;
  const Line = listItem ? "li" : "p";
  return (
    <Line className={cn("flex items-center gap-2 text-sm text-muted-foreground italic", listItem && "mt-2 px-2 py-1")}>
      A {kind} from someone you blocked.
      <Button variant="link" size="sm" className={`h-auto p-0 ${HIT_AREA_44}`} onClick={() => setShown(true)}>Show</Button>
    </Line>
  );
}
