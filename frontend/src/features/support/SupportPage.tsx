import { Link } from "@/shared/navigation";
import { formatRelative } from "@/shared/lib/dates";
import { useOnline } from "@/shared/lib/useOnline";
import { Button, buttonVariants } from "@/shared/ui/button";
import { ErrorState } from "@/shared/ui/ErrorState";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Skeleton } from "@/shared/ui/skeleton";
import { type Ticket, useMyTickets } from "./api";
import { CommonQuestions } from "./CommonQuestions";
import { isClosed, requestStatus } from "./requestStatus";
import { TicketStatusBadge } from "./TicketStatusBadge";
import { typeLabel } from "./ticketTypes";
import { requestRef } from "./requestRef";

const MONTH = 30 * 86_400_000;
const time = (iso: string | undefined) => (iso ? Date.parse(iso) : 0);
const needsMe = (r: Ticket) => r.status === "WAITING_ON_REPORTER";

/** HR-4: Waiting for you, then unread answers, then the latest update first. */
export function ordered(requests: Ticket[]): Ticket[] {
  const rank = (r: Ticket) => (needsMe(r) ? 0 : r.unread ? 1 : 2);
  return [...requests].sort((a, b) => rank(a) - rank(b) || time(b.updatedAt ?? b.createdAt) - time(a.updatedAt ?? a.createdAt));
}

function RequestRow({ request }: { request: Ticket }) {
  const status = requestStatus(request);
  const updated = request.updatedAt ?? request.createdAt;
  return (
    <li>
      <Link to={`/support/${request.number}`} className="flex items-start gap-3 rounded-lg border p-3 hover:bg-muted/50">
        <span className="min-w-0 flex-1 space-y-1">
          <span className="line-clamp-2 font-medium">{request.title}</span>
          <span className="block text-xs text-muted-foreground">
            {requestRef(request.number)} · {typeLabel(request.type)}
            {updated && <> · Updated <span suppressHydrationWarning>{formatRelative(updated)}</span></>}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-2">
          {request.unread && <><span aria-hidden="true" className="size-2 rounded-full bg-primary" /><span className="sr-only">New answer</span></>}
          <TicketStatusBadge {...status} />
        </span>
      </Link>
    </li>
  );
}

/** HR-2 section 3: my requests; closed ones older than 30 days fold under "Closed (n)". Nothing at all when there are none. */
function YourRequests() {
  const query = useMyTickets();
  const { data: requests, isPending, isError, refetch, isRefetching } = query;
  if (isPending) {
    return (
      <section aria-labelledby="your-requests" aria-busy="true" className="space-y-3">
        <h2 id="your-requests" className="text-lg font-semibold">Your requests</h2>
        {[0, 1, 2].map((i) => <Skeleton key={i} className="h-16" />)}
      </section>
    );
  }
  if (isError) {
    return (
      <section aria-labelledby="your-requests" className="space-y-3">
        <h2 id="your-requests" className="text-lg font-semibold">Your requests</h2>
        <ErrorState compact what="your requests" onRetry={refetch} retrying={isRefetching} />
      </section>
    );
  }
  if (!requests.length) return null;                                    // no empty card on a first visit
  const now = Date.now();
  const old = (r: Ticket) => isClosed(r.status) && !!r.closedAt && now - time(r.closedAt) > MONTH;
  const recent = ordered(requests.filter((r) => !old(r)));
  const folded = ordered(requests.filter(old));
  return (
    <section aria-labelledby="your-requests" className="space-y-3">
      <h2 id="your-requests" className="text-lg font-semibold">Your requests</h2>
      <ul className="space-y-3">{recent.map((r) => <RequestRow key={r.number} request={r} />)}</ul>
      {folded.length > 0 && (
        <details className="group">
          <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm font-medium">Closed ({folded.length})</summary>
          <ul className="mt-2 space-y-3">{folded.map((r) => <RequestRow key={r.number} request={r} />)}</ul>
        </details>
      )}
    </section>
  );
}

/** HR-2 section 2. Offline, the way in waits (PT-9). */
function AskUs() {
  const online = useOnline();
  const label = "Ask a question or report a problem";
  return (
    <section aria-labelledby="ask-us" className="space-y-2">
      <h2 id="ask-us" className="text-lg font-semibold">Still stuck? Ask us</h2>
      {online
        ? <Link to="/support/new" className={buttonVariants()}>{label}</Link>
        : <><Button disabled aria-describedby="ask-offline">{label}</Button> <p id="ask-offline" className="text-sm text-muted-foreground">You're offline.</p></>}
      <p className="text-sm text-muted-foreground">We usually answer within 2 days.</p>
    </section>
  );
}

/**
 * /support, the Help & feedback hub (help-requests.md HR-2): Common questions, Still stuck? Ask us, then Your requests;
 * Your requests comes first while one waits for me or has an answer I haven't opened.
 */
export function SupportPage() {
  const { data: requests } = useMyTickets();
  const urgent = !!requests?.some((r) => needsMe(r) || r.unread);
  return (
    <>
      <PageHeader title="Help & feedback" />
      <div className="max-w-3xl space-y-8">
        {/* HR-2: Your requests jumps above Common questions while one needs me */}
        {urgent ? <><YourRequests /><CommonQuestions /><AskUs /></> : <><CommonQuestions /><AskUs /><YourRequests /></>}
        {/* #1593: the privacy page, from where people ask about their data */}
        <p className="text-sm text-muted-foreground">
          How Clubroom handles your data: <Link to="/privacy" className="text-link underline underline-offset-4">Privacy</Link>
        </p>
      </div>
    </>
  );
}
