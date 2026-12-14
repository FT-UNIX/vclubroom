import { SearchXIcon } from "lucide-react";
import { Link } from "@/shared/navigation";
import { Button, buttonVariants } from "./button";

/**
 * The one no-results state for every search and filter (QS-1, #1181): "Nothing matches “ana”." with Clear search, and,
 * where a wider search exists, a link to it ("Search everyone for “ana”"). Without a query (filters only) it reads
 * "Nothing matches these filters." with Clear filters. `compact` is the one-line form inside pickers and panels.
 */
export function NoResults({ query, onClear, clearLabel, wider, compact = false }: {
  query?: string;
  onClear?: () => void;
  /** When the button clears more than the words (a category too): "Clear filters". */
  clearLabel?: string;
  wider?: { label: string; to: string };
  compact?: boolean;
}) {
  const q = query?.trim();
  const line = q ? <>Nothing matches “{q}”.</> : "Nothing matches these filters.";
  const actions = (
    <>
      {onClear && <Button type="button" variant="outline" size="sm" onClick={onClear}>{clearLabel ?? (q ? "Clear search" : "Clear filters")}</Button>}
      {wider && <Link to={wider.to} className={buttonVariants({ variant: "ghost", size: "sm" })}>{wider.label}</Link>}
    </>
  );
  if (compact) {
    return (
      <div role="status" className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <p>{line}</p>{actions}
      </div>
    );
  }
  return (
    <div role="status" className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed p-10 text-center">
      <SearchXIcon className="size-8 text-muted-foreground" aria-hidden="true" />
      <p className="text-lg font-semibold">{line}</p>
      <div className="flex flex-wrap justify-center gap-2">{actions}</div>
    </div>
  );
}
