import { ArrowLeftIcon } from "lucide-react";
import { PAGE_TITLES } from "@/shared/lib/pageTitles";
import { usePageTitle } from "@/shared/lib/usePageTitle";
import { BackLink } from "@/shared/ui/BackLink";
import { useEffect, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "@/shared/navigation";
import { toast } from "sonner";
import { formatDateTime } from "@/shared/lib/dates";
import { cn } from "@/shared/lib/utils";
import { Button, buttonVariants } from "@/shared/ui/button";
import { Field, FieldLabel } from "@/shared/ui/field";
import { Markdown } from "@/shared/ui/Markdown";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Skeleton } from "@/shared/ui/skeleton";
import { Textarea } from "@/shared/ui/textarea";
import { type Message, type TicketDetails, useMarkHelpSeen, useReopen, useReply, useSupportLive, useTicket } from "./api";
import { isClosed, requestStatus } from "./requestStatus";
import { TicketStatusBadge } from "./TicketStatusBadge";
import { typeLabel } from "./ticketTypes";
import { NotFoundState } from "@/shared/ui/NotFoundState";
import { CharacterCount, overLimitError, textLength } from "@/shared/ui/CharacterCount";
import { toastError } from "@/shared/ui/toastError";
import { ApiError } from "@/shared/api/errors";
import { ErrorState } from "@/shared/ui/ErrorState";
import { requestRef } from "./requestRef";

/** One message: the team's answers render their Markdown; mine show as typed. No team member's name (HF9-4). */
function MessageItem({ message }: { message: Message }) {
  const team = message.author === "TEAM";
  return (
    <li className={cn("space-y-1 rounded-lg border p-3", team && "border-primary/40 bg-muted/40")}>
      <p className="text-xs text-muted-foreground">
        <span className="font-medium text-foreground">{team ? "Clubroom team" : "You"}</span>
        {message.createdAt && ` · ${formatDateTime(message.createdAt)}`}
        {!team && !message.delivered && " · on its way to the team"}
      </p>
      {team ? <Markdown>{message.body ?? ""}</Markdown> : <p dir="auto" className="whitespace-pre-wrap text-sm wrap-anywhere">{message.body}</p>}
    </li>
  );
}

/** The box under the conversation: a reply, an answer the team waits for, or what's still wrong when reopening (HR-7). */
function ReplyForm({ label, send, pending, focus, onSent }: {
  label: string; send: (body: string, done: () => void) => void; pending: boolean; focus?: boolean; onSent?: () => void;
}) {
  const [body, setBody] = useState("");
  const [long, setLong] = useState(false);                 // FM-1: tried to send over the limit
  const field = useRef<HTMLTextAreaElement>(null);
  const over = long && textLength(body) > 5000;
  const [emptyTried, setEmptyTried] = useState(false);     // IV6-1 (#1384): sent empty, said at the field
  const empty = emptyTried && !body.trim();
  const fieldError = empty ? "Write your reply first." : over ? overLimitError(textLength(body), 5000) : null;
  // Waiting for you or Reopen: straight to the box, on a laptop only (a phone's keyboard would cover the answer)
  useEffect(() => { if (focus && window.matchMedia?.("(pointer: fine)").matches) field.current?.focus(); }, [focus]);
  return (
    <form className="space-y-2" onSubmit={(event) => {
      event.preventDefault();
      if (pending) return;                                   // F399-9: aria-disabled while it sends
      if (!body.trim()) { setEmptyTried(true); field.current?.focus(); return; }
      if (textLength(body) > 5000) { setLong(true); field.current?.focus(); return; }   // FM-1
      send(body, () => { setBody(""); onSent?.(); });
    }}>
      <Field>
        <FieldLabel htmlFor="reply">{label}</FieldLabel>
        <Textarea ref={field} id="reply" rows={4} value={body} onChange={(e) => { setBody(e.target.value); setEmptyTried(false); }}
                  aria-invalid={!!fieldError || undefined} aria-describedby={fieldError ? "reply-count reply-error" : "reply-count"} />
        <CharacterCount id="reply-count" length={textLength(body)} limit={5000} />
        {fieldError && <span id="reply-error" className="text-xs font-medium text-destructive-ink">{fieldError}</span>}
      </Field>
      <Button type="submit" busy={pending}>{pending ? "Sending…" : "Send reply"}</Button>
    </form>
  );
}

/** Closed (HR-7): Reopen once within 14 days of Done, else New request where the reply box was, which says it follows this one. */
function Closed({ request }: { request: TicketDetails }) {
  const reopen = useReopen(request.number ?? 0);
  const [reopening, setReopening] = useState(false);
  const askNew = <Link to={`/support/new?follows=${request.number}`} className={buttonVariants({ variant: "outline" })}>New request</Link>;
  if (reopening) {
    return (
      <ReplyForm label="What's still wrong?" focus pending={reopen.isPending}
                 send={(body, done) => reopen.mutate(body, { onSuccess: done, onError: () => toast.error("Couldn't reopen it. Try again.") })}
                 onSent={() => setReopening(false)} />
    );
  }
  return (
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground">This request is closed.</p>
      {request.status === "RESOLVED" && request.canReopen
        ? <Button type="button" variant="outline" onClick={() => setReopening(true)}>Reopen</Button>
        : askNew}
    </div>
  );
}

/** /support/:number (help-requests.md HR-7): one of my requests, where it stands, and its conversation with the team. */
export function TicketPage() {
  const number = Number(useParams().number);
  const query = useTicket(number);
  useMarkHelpSeen(query.data);                                  // #1464: opened, so the menu's dot goes
  const { data: ticket, isPending, error } = query;
  const reply = useReply(number);
  useSupportLive();
  const [params] = useSearchParams();
  const sent = params.get("sent") === "1";
  const sentLine = useRef<HTMLParagraphElement>(null);
  const shown = !!ticket;
  useEffect(() => { if (sent && shown) sentLine.current?.focus(); }, [sent, shown]);   // HR-3: focus goes to it
  // RQ-6 (#1464): "{title} · Help & feedback · Clubroom", as the Next app's generateMetadata; a page that isn't
  // there names itself (NotFoundState), so this one only falls back
  usePageTitle(ticket ? ticket.title ?? requestRef(ticket.number) : null, PAGE_TITLES.support, { fallback: !ticket });

  // Q399-7: offline (the load waits) or any failure but 404 and 403 is a failed load, with Try again
  const gone = error instanceof ApiError && (error.status === 404 || error.status === 403);
  if ((isPending && query.fetchStatus === "paused") || (error && !gone)) {
    return <ErrorState what="this request" onRetry={() => void query.refetch()} retrying={query.isRefetching} />;
  }
  if (isPending) return <Skeleton className="h-48 max-w-3xl" />;
  if (gone || !ticket) {
    // NX-3: what isn't available, and the way back to the list
    return <NotFoundState pageTitle="Request isn't available" title="This request isn't available."
                       action={<Link to="/support" className="text-link text-sm underline underline-offset-4"><span aria-hidden="true">← </span>Your requests</Link>} />;
  }

  const status = requestStatus(ticket);
  const waiting = ticket.status === "WAITING_ON_REPORTER";
  const send = (body: string, done: () => void) => reply.mutate(body, {
    onSuccess: done,
    onError: (error) => {
      toastError(error, "send your reply");
      // closed meanwhile: the page shows it closed, with New request where the reply box was
      if (error instanceof ApiError && error.code === "TICKET_CLOSED") void query.refetch();
    },
  });

  return (
    <>
      <BackLink to="/support" className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeftIcon className="size-4" aria-hidden="true" /> Help & feedback
      </BackLink>
      {sent && (
        <p ref={sentLine} tabIndex={-1} role="status" className="mb-4 max-w-3xl rounded-lg border p-3 text-sm font-medium outline-hidden">
          Request {requestRef(ticket.number)} sent. We'll answer here and by email.
        </p>
      )}
      <div className="max-w-3xl space-y-2">{/* the status sits with the request, not at the window's edge (#822) */}
        <PageHeader title={ticket.title ?? requestRef(ticket.number)}
                    description={`${requestRef(ticket.number)} · ${typeLabel(ticket.type)}${ticket.createdAt ? ` · sent ${formatDateTime(ticket.createdAt)}` : ""}`}
                    actions={<TicketStatusBadge {...status} />} />
        {/* HR-10: the status line is the page's status region */}
        {/* RQ-5 (#1464, help-requests.md:98): on a phone the box isn't focused for you (the keyboard would hide the answer):
            the status line ends with a way to it, outside the status region so the line it says stays the same */}
        <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
          <span role="status" className={waiting ? "font-medium" : "text-muted-foreground"}>{status.line}</span>
          {waiting && ticket.canReply && (
            <a href="#reply" className="hidden min-h-11 items-center text-link underline underline-offset-4 pointer-coarse:inline-flex"
               onClick={(event) => { event.preventDefault(); const box = document.getElementById("reply"); box?.scrollIntoView({ block: "center" }); box?.focus(); }}>Answer</a>
          )}
        </p>
      </div>
      <div className="mt-6 max-w-3xl space-y-6">
        <section aria-labelledby="conversation-heading" className="space-y-3">
          <h2 id="conversation-heading" className="text-lg font-semibold">Conversation</h2>
          <ul className="space-y-3">
            {/* RQ-7 (#1464): what I wrote is the conversation's first item, "You · sent …" */}
            <li className="space-y-1 rounded-lg border p-3">
              <p className="text-xs text-muted-foreground">
                <span className="font-medium text-foreground">You</span>{ticket.createdAt && ` · ${formatDateTime(ticket.createdAt)}`}
              </p>
              <p dir="auto" className="whitespace-pre-wrap text-sm wrap-anywhere">{ticket.description}</p>
              {ticket.pageUrl && <p className="text-xs text-muted-foreground">Page: <Link to={ticket.pageUrl} className="text-link underline underline-offset-4">{ticket.pageUrl}</Link></p>}
            </li>
            {ticket.messages?.map((m) => <MessageItem key={m.id} message={m} />)}
          </ul>
          {ticket.messages?.length === 0 && <p className="text-sm text-muted-foreground">No answers yet. We'll let you know when we write.</p>}
          {isClosed(ticket.status) ? <Closed request={ticket} />
            : ticket.canReply && <ReplyForm label={waiting ? "Your answer" : "Your reply"} focus={waiting} pending={reply.isPending} send={send} />}
        </section>
      </div>
    </>
  );
}
