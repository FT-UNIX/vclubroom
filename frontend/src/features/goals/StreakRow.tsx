import { cn } from "@/shared/lib/utils";
import { StreakCount } from "./StreakCount";
import type { Goal } from "./api";

const TEXT = { DONE: "done", NAPPED: "napped", MISSED: "missed", OPEN: "still open" } as const;

/** A duck footprint on a 6×6 pixel grid: three toes and a pad. */
function Footprint() {
  return (
    <svg viewBox="0 0 6 6" className="size-3 [image-rendering:pixelated]" shapeRendering="crispEdges" aria-hidden="true">
      <path fill="currentColor" d="M0 0h1v2H0zM2.5 0h1v2h-1zM5 0h1v2H5zM1 2h4v1H1zM2 3h2v3H2z" />
    </svg>
  );
}

/**
 * The last 14 days (or 8 weeks) of a challenge as duck footprints (E36-S02, E34-S08 look): a footprint for a day
 * checked in, a blue "z" for a duck nap (the forgiven day), a hollow square for a miss, a dashed one for today while
 * it's still open. Shape tells them apart, not colour alone; the text equivalent is beside it.
 */
export function StreakRow({ challenge, cadence }: { challenge: NonNullable<Goal["challenge"]>; cadence?: Goal["cadence"] }) {
  const recent = challenge.recent ?? [];
  // EG-2 (#1829, polish-epics.md:95): "3-day streak" / "3-week streak", never "period"
  const unit = cadence === "WEEKLY" ? "week" : "day";
  const summary = `${challenge.currentStreak ?? 0}-${unit} streak, longest ${challenge.longestStreak ?? 0}`;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <ol aria-label={`Recent: ${recent.map((d) => `${d.period} ${TEXT[d.mark ?? "MISSED"]}`).join(", ")}`} className="flex flex-wrap gap-1">   {/* EG-1: wraps at 200% on a phone */}
        {recent.map((d) => (
          <li key={d.period} data-mark={d.mark} title={`${d.period}: ${TEXT[d.mark ?? "MISSED"]}`}
              className={cn("flex size-4 items-center justify-center rounded-[3px] font-mono text-xs leading-none",
                d.mark === "DONE" && "text-accent-duck",
                d.mark === "NAPPED" && "font-bold text-link",
                d.mark === "MISSED" && "ring-1 ring-input ring-inset",
                d.mark === "OPEN" && "outline-1 -outline-offset-1 outline-accent-duck outline-dashed")}>
            {d.mark === "DONE" && <Footprint />}
            {d.mark === "NAPPED" && "z"}
          </li>
        ))}
      </ol>
      <span aria-hidden="true"><StreakCount value={challenge.currentStreak} /> · longest {challenge.longestStreak ?? 0}</span>
      <span className="sr-only">{summary}</span>
    </div>
  );
}
