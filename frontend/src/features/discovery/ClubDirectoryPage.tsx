import { PlusIcon, SearchIcon, XIcon } from "lucide-react";
import { isolate } from "@/shared/lib/bidi";
import { NoResults } from "@/shared/ui/NoResults";
import { type ReactNode, useEffect, useState } from "react";
import { Link, useSearchParams } from "@/shared/navigation";
import { useMe } from "@/features/auth";
import { cn } from "@/shared/lib/utils";
import { useDebounce } from "@/shared/lib/useDebounce";
import { Button, buttonVariants } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Skeleton } from "@/shared/ui/skeleton";
import { Switch } from "@/shared/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { PAGE_SIZE, readFilters, useCategories, useDirectory } from "./api";
import { ClubCard } from "./ClubCard";
import { ErrorState } from "@/shared/ui/ErrorState";
import { Loading } from "@/shared/ui/Loading";

const SORTS = [
  { value: "active", label: "Most active" },
  { value: "new", label: "Newest" },
  { value: "members", label: "Most members" },
  { value: "name", label: "A–Z" },
];

/** /clubs, public: search, filters, sort and pages, all kept in the URL query. */
export function ClubDirectoryPage() {
  const [params, setParams] = useSearchParams();
  const filters = readFilters(params);
  const [search, setSearch] = useState(filters.q ?? "");
  const debouncedSearch = useDebounce(search.trim());
  const { data: categories } = useCategories();
  const { data: result, isPending, isError, refetch, isRefetching } = useDirectory(filters);

  /** Changes some query parameters; undefined removes one. Any filter change goes back to the first page. */
  function update(changes: Record<string, string | undefined>) {
    setParams((current) => {
      const next = new URLSearchParams(current);
      Object.entries({ page: undefined, ...changes }).forEach(([key, value]) => {
        if (value) next.set(key, value);
        else next.delete(key);
      });
      return next;
    });
  }

  // The search box writes to the URL only once the user pauses typing.
  useEffect(() => {
    setParams((current) => {
      if ((current.get("q") ?? "") === debouncedSearch) return current;
      const next = new URLSearchParams(current);
      if (debouncedSearch) next.set("q", debouncedSearch);
      else next.delete("q");
      next.delete("page");
      return next;
    }, { replace: true });
  }, [debouncedSearch, setParams]);

  function clearFilters() {
    setSearch("");
    setParams(new URLSearchParams());
  }

  const { data: me } = useMe();
  const total = result?.totalElements ?? 0;
  const pages = Math.max(Math.ceil(total / PAGE_SIZE), 1);

  return (
    <div className="space-y-6">
      <PageHeader title="Clubs" description="Find a club to join."   // CD-2 (#1517)
                  actions={me && (   // E47-S04: where members look for it
                    <Link to="/clubs/new" className={buttonVariants({ variant: "outline" })}><PlusIcon aria-hidden="true" /> Start a club</Link>
                  )} />

      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <div className="relative min-w-60 flex-1">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input
              type="search"
              aria-label="Search clubs"
              placeholder="Search by name, topic or tag"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="pl-8"
            />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Switch
              checked={filters.status === "ALL"}
              onCheckedChange={(on) => update({ status: on ? "ALL" : undefined })}
            />
            Show archived clubs
          </label>
        </div>

        <div role="group" aria-label="Category" className="flex flex-wrap gap-2">
          <Chip pressed={!filters.category} onClick={() => update({ category: undefined })}>All</Chip>
          {categories?.map((category) => (
            <Chip key={category} pressed={filters.category === category} onClick={() => update({ category })}>
              {category}
            </Chip>
          ))}
          {filters.tag && (
            <Chip pressed onClick={() => update({ tag: undefined })} label={`Remove filter: #${isolate(filters.tag)}`}>   {/* DS-1: starts with what it shows */}
              #{filters.tag} <XIcon className="size-3.5" aria-hidden="true" />
            </Chip>
          )}
        </div>

        {/* MD-3 (#1074): a select on phones, where the segmented control pushed the page sideways at 320 */}
        <label className="flex items-center gap-2 text-sm font-medium sm:hidden">
          Sort:
          <select value={filters.sort} onChange={(event) => update({ sort: event.target.value === "active" ? undefined : event.target.value })}
                  className="h-11 min-w-0 flex-1 rounded-lg border border-input bg-muted px-2.5 text-base outline-hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring">
            {SORTS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <Tabs value={filters.sort} className="max-sm:hidden" onValueChange={(sort) => update({ sort: sort === "active" ? undefined : String(sort) })}>
          <TabsList aria-label="Sort" className="flex-wrap">
            {SORTS.map(({ value, label }) => <TabsTrigger key={value} value={value}>{label}</TabsTrigger>)}
          </TabsList>
        </Tabs>
      </div>

      {/* D6 (#1517): a filter's new count is said, "0 clubs" too: the region stays mounted whatever shows below */}
      <p role="status" className="sr-only">{isPending || (isError && !result) ? "" : `${total} ${total === 1 ? "club" : "clubs"}`}</p>
      {isPending ? (
        <Loading label="Loading clubs…">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-36" />)}
          </div>
        </Loading>
      ) : isError && !result ? (
        <ErrorState what="the clubs" onRetry={refetch} retrying={isRefetching} />
      ) : total === 0 ? (
        <NoResults query={filters.q} onClear={clearFilters}
                   clearLabel={[...params.keys()].some((name) => name !== "q") ? "Clear filters" : undefined} />
      ) : (
        <section aria-label="Results" className="space-y-4">
          {/* R7F-25: the results' heading, so H goes h1 "Clubs" → h2 "12 clubs" → h3 cards */}
          <h2 className="text-sm font-normal text-muted-foreground">{total} {total === 1 ? "club" : "clubs"}</h2>
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {result?.items?.map((club) => <li key={club.clubId}><ClubCard club={club} /></li>)}
          </ul>
          {pages > 1 && (
            <nav aria-label="Pages" className="flex items-center justify-center gap-3">
              <PageLink page={filters.page - 1} disabled={filters.page === 0} params={params}>Previous</PageLink>
              <span className="text-sm text-muted-foreground">Page {filters.page + 1} of {pages}</span>
              <PageLink page={filters.page + 1} disabled={filters.page + 1 >= pages} params={params}>Next</PageLink>
            </nav>
          )}
        </section>
      )}
    </div>
  );
}

/** Previous / Next: links to the page's URL (they work without JavaScript, NX-4), the other filters kept. */
function PageLink({ page, disabled, params, children }: { page: number; disabled: boolean; params: URLSearchParams; children: ReactNode }) {
  // DS-2 (PT-30): at the ends it stays focusable (aria-disabled), so focus doesn't drop to the page
  if (disabled) return <Button variant="outline" aria-disabled>{children}</Button>;
  const next = new URLSearchParams(params);
  if (page > 0) next.set("page", String(page));
  else next.delete("page");
  const query = next.toString();
  return (
    <Link to={query ? `/clubs?${query}` : "/clubs"} onClick={() => window.scrollTo({ top: 0 })} className={buttonVariants({ variant: "outline" })}>
      {children}
    </Link>
  );
}

function Chip({ pressed, onClick, label, children }: { pressed: boolean; onClick: () => void; label?: string; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      aria-label={label}
      onClick={onClick}
      className={cn(
        "inline-flex items-center justify-center gap-1 rounded-full border px-3 py-1 text-sm transition-colors pointer-coarse:min-h-11 pointer-coarse:min-w-11 outline-hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring",
        // a state, not an action: the muted fill and border of the sort control beside it
        pressed ? "border-input bg-muted font-medium text-foreground" : "hover:border-primary/50 hover:bg-accent/40",
      )}
    >
      {children}
    </button>
  );
}
