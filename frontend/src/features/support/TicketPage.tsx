import { ArrowLeftIcon } from "lucide-react";
import { BackLink } from "@/shared/ui/BackLink";
import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "@/shared/navigation";
import { toast } from "sonner";
import { formatDateTime } from "@/shared/lib/dates";
import { cn } from "@/shared/lib/utils";
import { Button, buttonVariants } from "@/shared/ui/button";
import { Field, FieldLabel } from "@/shared/ui/field";
import { Markdown } from "@/shared/ui/Markdown";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Skeleton } from "@/shared/ui/skeleton";
import { Textarea } from "@/shared/ui/textarea";
import { type Message, type TicketDetails, useReopen, useReply, useSupportLive, useTicket } from "./api";
import { isClosed, requestStatus } from "./requestStatus";
import { TicketStatusBadge } from "./TicketStatusBadge";
import { typeLabel } from "./ticketTypes";
import { NotFoundState } from "@/shared/ui/NotFoundState";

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
      {team ? <Markdown>{message.body ?? ""}</Markdown> : <p className="whitespace-pre-wrap text-sm">{message.body}</p>}
    </li>
  );
}

/** The box under the conversation: a reply, an answer the team waits for, or what's still wrong when reopening (HR-7). */
function ReplyForm({ label, send, pending, focus, onSent }: {
  label: string; send: (body: string, done: () => void) => void; pending: boolean; focus?: boolean; onSent?: () => void;
}) {
  const [body, setBody] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  // Waiting for you or Reopen: straight to the box, on a laptop only (a phone's keyboard would cover the answer)
  useEffect(() => { if (focus && window.matchMedia?.("(pointer: fine)").matches) field.current?.focus(); }, [focus]);
  return (
    <form className="space-y-2" onSubmit={(event) => {
      event.preventDefault();
      send(body, () => { setBody(""); onSent?.(); });
    }}>
      <Field>
        <FieldLabel htmlFor="reply">{label}</FieldLabel>
        <Textarea ref={field} id="reply" rows={4} maxLength={5000} value={body} onChange={(e) => setBody(e.target.value)} />
      </Field>
      <Button type="submit" disabled={!body.trim() || pending}>Send reply</Button>
    </form>
  );
}

/** Closed (HR-7): Reopen once within 14 days of Done, else Ask a new question, which says it follows this one. */
function Closed({ request }: { request: TicketDetails }) {
  const reopen = useReopen(request.number ?? 0);
  const [reopening, setReopening] = useState(false);
  const askNew = <Link to={`/support/new?follows=${request.number}`} className={buttonVariants({ variant: "outline" })}>Ask a new question</Link>;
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
  const { data: ticket, isPending, isError } = useTicket(number);
  const reply = useReply(number);
  useSupportLive();

  if (isPending) return <Skeleton className="h-48 max-w-3xl" />;
  if (isError || !ticket) {
    return <NotFoundState pageTitle="Ticket not found" title="Ticket not found" description="It doesn't exist, or it isn't yours."
                       action={<Link to="/support" className="text-link text-sm underline underline-offset-4">Your requests</Link>} />;
  }

  const status = requestStatus(ticket);
  const waiting = ticket.status === "WAITING_ON_REPORTER";
  const send = (body: string, done: () => void) => reply.mutate(body, {
    onSuccess: done,
    onError: () => toast.error("Couldn't send your reply. Try again."),
  });

  return (
    <>
      <BackLink to="/support" className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeftIcon className="size-4" aria-hidden="true" /> Help & feedback
      </BackLink>
      <div className="max-w-3xl space-y-2">{/* the status sits with the request, not at the window's edge (#822) */}
        <PageHeader title={ticket.title ?? `Request #${ticket.number}`}
                    description={`#${ticket.number} · ${typeLabel(ticket.type)}${ticket.createdAt ? ` · sent ${formatDateTime(ticket.createdAt)}` : ""}`}
                    actions={<TicketStatusBadge {...status} />} />
        {/* HR-10: the status line is the page's status region */}
        <p role="status" className={cn("text-sm", waiting ? "font-medium" : "text-muted-foreground")}>{status.line}</p>
      </div>
      <div className="mt-6 max-w-3xl space-y-6">
        <div className="space-y-3">
          <p className="whitespace-pre-wrap rounded-lg border p-4 text-sm">{ticket.description}</p>
          {ticket.pageUrl && <p className="text-sm text-muted-foreground">Page: <Link to={ticket.pageUrl} className="text-link underline underline-offset-4">{ticket.pageUrl}</Link></p>}
        </div>
        <section aria-labelledby="conversation-heading" className="space-y-3">
          <h2 id="conversation-heading" className="text-lg font-semibold">Conversation</h2>
          {ticket.messages?.length === 0 && <p className="text-sm text-muted-foreground">No answers yet. We'll let you know when we write.</p>}
          <ul className="space-y-3">
            {ticket.messages?.map((m) => <MessageItem key={m.id} message={m} />)}
          </ul>
          {isClosed(ticket.status) ? <Closed request={ticket} />
            : ticket.canReply && <ReplyForm label={waiting ? "Your answer" : "Your reply"} focus={waiting} pending={reply.isPending} send={send} />}
        </section>
      </div>
    </>
  );
}
