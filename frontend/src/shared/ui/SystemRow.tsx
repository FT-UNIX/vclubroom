import { FlagIcon, TargetIcon } from "lucide-react";
import { formatDateTime } from "@/shared/lib/dates";
import { PersonLink } from "./PersonLink";
import { personName } from "@/shared/lib/bidi";

const ICONS: Record<string, typeof FlagIcon> = { GOAL_MILESTONE: TargetIcon, GOAL_FINISHED: FlagIcon };

/**
 * A row the platform writes in a chat or a thread (E36-S03), about someone: "Ana finished Chapters 1–5". Centred and
 * muted like a divider, with an icon (no emoji), no avatar and no actions.
 */
export function SystemRow({ kind, person, body, at }: {
  kind?: string; person?: { login?: string; displayName?: string }; body?: string; at?: string;
}) {
  const Icon = ICONS[kind ?? ""] ?? FlagIcon;
  return (
    <p data-system-kind={kind} className="flex items-center justify-center gap-1.5 py-1 text-center text-sm text-muted-foreground"
       title={at ? formatDateTime(at) : undefined}>
      <Icon aria-hidden="true" className="size-4 shrink-0" />
      <span><PersonLink login={person?.login} name={personName(person)} className="font-semibold" /> {body}</span>
    </p>
  );
}
