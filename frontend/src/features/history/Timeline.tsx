import { ArchiveIcon, CrownIcon, FlagIcon, type LucideIcon, RotateCcwIcon, SendIcon, UserMinusIcon } from "lucide-react";
import type { ReactNode } from "react";
import { formatDate, formatDateTime } from "@/shared/lib/dates";
import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";
import { type TimelineEntry, useTimeline } from "./api";
import { failedLoad } from "@/shared/ui/failedLoad";
import { personName } from "@/shared/lib/bidi";

// PD-1, PT-8: "Deleted account" for someone gone, never "Someone"; the name isolated so "{actor} removed … by {person}" keeps its order
const name = (person: TimelineEntry["actor"]) => <bdi translate="no" className="font-medium">{personName(person)}</bdi>;

/**
 * One sentence per fact (history.md §4). The reason in data tells how an owner came or went. `restored`: this
 * archival was undone by a later restore (TL-2), so its era doesn't end there.
 */
function describe(entry: TimelineEntry, restored: boolean): { icon: LucideIcon; text: ReactNode } {
  const reason = typeof entry.data?.reason === "string" ? entry.data.reason : "";
  const type: string | undefined = entry.type;                // RESTORED comes with #1206's backend
  switch (type) {
    case "CREATION_REQUESTED":
      return { icon: SendIcon, text: <>{name(entry.subject)} asked to create the club</> };
    case "FOUNDED":
      return { icon: FlagIcon, text: <>Founded by {name(entry.subject)}: era {entry.era} begins</> };
    case "OWNER_ADDED":
      return {
        icon: CrownIcon,
        text: reason === "INVITATION" ? <>{name(entry.subject)} became an owner, invited by {name(entry.actor)}</>
          : reason === "ADMIN" ? <>{name(entry.subject)} was made an owner by an admin</>
          : <>{name(entry.subject)} became an owner</>,
      };
    case "OWNER_STEPPED_DOWN":
      return { icon: UserMinusIcon, text: <>{name(entry.subject)} stepped down as owner</> };
    case "OWNER_REMOVED":
      return {
        icon: UserMinusIcon,
        text: reason === "REVIVAL" ? <>{name(entry.subject)} stopped being an owner when the club was revived</>
          : <>{name(entry.subject)} was removed as owner by an admin</>,
      };
    case "ARCHIVED":
      return { icon: ArchiveIcon, text: <>Archived{reason && <>: {reason}</>}{!restored && <>. Era {entry.era} ends</>}</> };
    case "RESTORED":                                          // TL-4: data is only {by}, never the admin's reason
      return {
        icon: RotateCcwIcon,
        text: entry.data?.by === "ADMIN" ? <>Restored by an admin: era {entry.era} goes on</>
          : <>Restored by {name(entry.actor ?? entry.subject)}: era {entry.era} goes on</>,
      };
    case "REVIVED":
      return { icon: RotateCcwIcon, text: <>Revived by {name(entry.subject)}: era {entry.era} begins</> };
    default:                                                  // TL-1: never the raw type
      return { icon: FlagIcon, text: <>Something changed</> };
  }
}

/**
 * TL-2: the archivals a restore undid. Newest first, a RESTORED of era n marks n; the next ARCHIVED of era n is the one
 * it undid (shown without ". Era n ends") and clears the mark, so an earlier archival in that era that nothing undid
 * still ends it.
 */
function undoneArchivals(entries: TimelineEntry[]): Set<string> {
  const restoredEras = new Set<number>();
  const undone = new Set<string>();
  for (const entry of entries) {
    const type: string | undefined = entry.type;
    if (entry.era === undefined) continue;
    if (type === "RESTORED") restoredEras.add(entry.era);
    else if (type === "ARCHIVED" && restoredEras.delete(entry.era)) undone.add(entry.id ?? "");
  }
  return undone;
}

/** The club's lifecycle, newest first (history module). */
export function Timeline({ clubId }: { clubId: string }) {
  const timeline = useTimeline(clubId);
  const { data, isPending, hasNextPage, fetchNextPage, isFetchingNextPage } = timeline;
  const entries = data?.pages.flatMap((page) => page.items ?? []) ?? [];

  if (isPending) return <Skeleton className="h-24" aria-hidden="true" />;
  const restoredArchivals = undoneArchivals(entries);
  const failed = failedLoad(timeline, "the club's history");
  if (failed) return failed;
  // IV2-3: copy TO REVIEW
  if (entries.length === 0) return <p className="text-sm text-muted-foreground">Nothing in its history yet.</p>;
  return (
    <div className="space-y-2">
      <ol aria-label="Timeline" className="space-y-3 border-l pl-4">
        {entries.map((entry) => {
          const { icon: Icon, text } = describe(entry, restoredArchivals.has(entry.id ?? ""));
          return (
            <li key={entry.id} className="relative text-sm">
              <span className="absolute top-0.5 -left-[1.6rem] flex size-5 items-center justify-center rounded-full border bg-background">
                <Icon className="size-3 text-muted-foreground" aria-hidden="true" />
              </span>
              <p>{text}</p>
              {entry.occurredAt && (
                <time dateTime={entry.occurredAt} title={formatDateTime(entry.occurredAt)} className="text-xs text-muted-foreground">
                  {formatDate(entry.occurredAt)}
                </time>
              )}
            </li>
          );
        })}
      </ol>
      {hasNextPage && (
        <Button variant="ghost" size="sm" aria-disabled={isFetchingNextPage || undefined} onClick={() => { if (!isFetchingNextPage) void fetchNextPage(); }}>
          {isFetchingNextPage ? "Loading…" : "Older events"}
        </Button>
      )}
    </div>
  );
}
