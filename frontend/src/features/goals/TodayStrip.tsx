import { useState } from "react";
import { Link } from "@/shared/navigation";
import { formatDate } from "@/shared/lib/dates";
import { useGoalsToday } from "./api";
import { StreakCount } from "./StreakCount";
import { CheckInButton } from "./CheckInButton";
import { cn } from "@/shared/lib/utils";
import { HIT_AREA_44 } from "@/shared/ui/hitArea";

/**
 * My Today across my clubs (E36-S02): challenges to check in to and what's due soon. Hidden when there's nothing; at
 * most 3 rows, then "See all". Standalone, so it can move to the member Home later.
 */
export function TodayStrip() {
  const { data: entries } = useGoalsToday();
  const [all, setAll] = useState(false);
  if (!entries?.length) return null;
  const shown = all ? entries : entries.slice(0, 3);
  return (
    <section aria-labelledby="today-heading" className="max-w-2xl space-y-2 rounded-xl border p-3">
      <h2 id="today-heading" className="text-sm font-semibold">Today <span className="font-normal text-muted-foreground">· days end at 04:00</span></h2>
      <ul className="space-y-1.5">
        {shown.map((e) => (
          <li key={`${e.goalId}-${e.itemId ?? "challenge"}`} className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <Link to={`/c/${e.clubSlug}/goals/${e.goalId}`} className="min-w-0 hover:underline">
              {e.itemId ? <>{e.itemTitle} <span className="text-muted-foreground">· due {e.dueOn ? formatDate(e.dueOn) : ""}</span></>
                : <>{e.goalTitle} <span className="text-muted-foreground">· <StreakCount value={e.currentStreak} /></span></>}
              <span className="ml-1 text-xs text-muted-foreground">{e.clubName}</span>
            </Link>
            {!e.itemId && <CheckInButton goalId={e.goalId ?? ""} checkedIn={!!e.checkedIn} title={e.goalTitle} club={e.clubName} />}
          </li>
        ))}
      </ul>
      {entries.length > 3 && !all && (
        <button type="button" onClick={() => setAll(true)} className={cn(HIT_AREA_44, "text-xs text-muted-foreground underline")}>See all ({entries.length})</button>
      )}
    </section>
  );
}
