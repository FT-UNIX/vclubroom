import { Skeleton } from "@/shared/ui/skeleton";
import { Loading } from "../../client/member-loading";

/**
 * PW-4 (#1613): while a member page renders on the server, its place shows a skeleton at once, as the SPA's lazy
 * routes do, and says what's happening (R8I-1) if it takes a while.
 */
export default function MemberLoading() {
  return (
    <Loading label="Loading the page…" className="space-y-4">
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-40" />
    </Loading>
  );
}
