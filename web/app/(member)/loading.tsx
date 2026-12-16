import { Skeleton } from "@/shared/ui/skeleton";
import { Loading, SlowNotice } from "../../client/member-loading";

/**
 * PW-4 (#1613): while a member page renders on the server, its place shows a skeleton at once, as the SPA's lazy
 * routes do, and says what's happening (R8I-1) if it takes a while. W-3 (PT-9): from 10 s, "This is taking longer
 * than usual." with Try again, as the SPA's page spinner says it.
 */
export default function MemberLoading() {
  return (
    <>
      <Loading label="Loading the page…" className="space-y-4">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-40" />
      </Loading>
      <SlowNotice />
    </>
  );
}
