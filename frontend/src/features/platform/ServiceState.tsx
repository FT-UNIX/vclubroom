import { CircleCheckIcon, OctagonXIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react";
import { cn } from "@/shared/lib/utils";
import type { ServiceState } from "./api";

/** SP-2: each state has a word, a shape and a colour, so none is told apart by colour alone. */
export const STATE_WORD: Record<ServiceState, string> = {
  OPERATIONAL: "Working", UPDATING: "Updating", DEGRADED: "Partly working", DOWN: "Not working",
};

/** The state's tone, for text and icons: live green, link blue, amber, destructive red. */
export const STATE_TONE: Record<ServiceState, string> = {
  OPERATIONAL: "text-live-ink",
  UPDATING: "text-link",
  DEGRADED: "text-amber-700 dark:text-amber-400",
  DOWN: "text-destructive",
};

const ICON = { OPERATIONAL: CircleCheckIcon, UPDATING: RefreshCwIcon, DEGRADED: TriangleAlertIcon, DOWN: OctagonXIcon };

/** Worst first (SP-2): the summary is the worst row's. */
export const STATE_ORDER: ServiceState[] = ["DOWN", "DEGRADED", "UPDATING", "OPERATIONAL"];

/** The state's icon and word, in its tone. The arrows of Updating don't spin: nothing on these pages moves. */
export function ServiceStateLabel({ state, className, hidden, word }: {
  state: ServiceState | undefined; className?: string;
  /** Hide it from screen readers where the row already says the state in words. */
  hidden?: boolean;
  /** Another word for the state, keeping its shape and tone ("Partly down" in the summary). */
  word?: string;
}) {
  if (!state) return null;
  const Icon = ICON[state];
  return (
    <span aria-hidden={hidden || undefined} className={cn("inline-flex shrink-0 items-center gap-1.5 text-sm font-medium", STATE_TONE[state], className)}>
      {/* Working is a filled circle with the check cut out of it (SP-2) */}
      <Icon aria-hidden="true" className={cn("size-4", state === "OPERATIONAL" && "fill-current [&_path]:stroke-card")} strokeWidth={2.25} />
      {word ?? STATE_WORD[state]}
    </span>
  );
}
