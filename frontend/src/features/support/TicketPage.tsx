import { ArrowLeftIcon } from "lucide-react";
import { BackLink } from "@/shared/ui/BackLink";
import { useState } from "react";
import { Link, useParams } from "@/shared/navigation";
import { toast } from "sonner";
import { formatDateTime } from "@/shared/lib/dates";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { Field, FieldLabel } from "@/shared/ui/field";
import { Markdown } from "@/shared/ui/Markdown";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Skeleton } from "@/shared/ui/skeleton";
import { Textarea } from "@/shared/ui/textarea";
import { type Message, useReply, useSupportLive, useTicket } from "./api";
import { LinkedWork } from "./LinkedWork";
import { TicketStatusBadge } from "./TicketStatusBadge";
import { typeLabel } from "./ticketTypes";
import { NotFoundState } from "@/shared/ui/NotFoundState";
import { CharacterCount, overLimitError, textLength } from "@/shared/ui/CharacterCount";
import { failedLoad } from "@/shared/ui/failedLoad";
import { ApiError } from "@/shared/api/errors";

/** One message: the team's answers render their Markdown; mine show as typed. */
function MessageItem({ message }: { message: Message }) {
  const team = message.author === "TEAM";
  return (
    <li className={cn("space-y-1 rounded-lg border p-3", team && "border-primary/40 bg-muted/40")}>
      <p className="text-xs text-muted-foreground">
        <span className="font-medium text-foreground">{team ? "Support team" : "You"}</span>
        {message.createdAt && ` · ${formatDateTime(message.createdAt)}`}
        {!team && !message.delivered && " · on its way to the team"}
      </p>
      {team ? <Markdown>{message.body ?? ""}</Markdown> : <p className="whitespace-pre-wrap text-sm">{message.body}</p>}
    </li>
  );
}

/** /support/:number (E17-S02, E17-S03, E18-S03): one of my tickets, the work it led to, and its conversation with the team. */
export function TicketPage() {
  const number = Number(useParams().number);
  const ticketQuery = useTicket(number);
  const { data: ticket, isPending, error } = ticketQuery;
  const reply = useReply(number);
  const [body, setBody] = useState("");
  const [long, setLong] = useState(false);                 // FM-1: tried to send a reply over the limit
  useSupportLive();

  if (isPending) return <Skeleton className="h-48 max-w-3xl" />;
  // R3A-2, IV2-6: a failure that isn't a 404 or 403 says it couldn't load, with Try again
  const gone = error instanceof ApiError && (error.status === 404 || error.status === 403);
  const failed = gone ? null : failedLoad(ticketQuery, "this ticket");
  if (failed) return failed;
  if (gone || !ticket) {
    return <NotFoundState pageTitle="Ticket isn't available" title="This ticket isn't available."
                       action={<Link to="/support" className="text-link text-sm underline underline-offset-4">My tickets</Link>} />;
  }

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (textLength(body) > 5000) { setLong(true); document.getElementById("reply")?.focus(); return; }   // FM-1
    reply.mutate(body, {
      onSuccess: () => setBody(""),
      onError: (error) => toast.error(error.message),
    });
  }

  return (
    <>
      <BackLink to="/support" className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeftIcon className="size-4" aria-hidden="true" /> My tickets
      </BackLink>
      <div className="max-w-3xl">{/* the status sits with the ticket, not at the window's edge (#822) */}
        <PageHeader title={ticket.title ?? ticket.ref ?? "Ticket"}
                    description={`${ticket.ref} · ${typeLabel(ticket.type)}${ticket.createdAt ? ` · sent ${formatDateTime(ticket.createdAt)}` : ""}`}
                    actions={ticket.status && <TicketStatusBadge status={ticket.status} />} />
      </div>
      <div className="max-w-3xl space-y-6">
        <div className="space-y-3">
          <p className="whitespace-pre-wrap rounded-lg border p-4 text-sm">{ticket.description}</p>
          {ticket.pageUrl && <p className="text-sm text-muted-foreground">Page: <Link to={ticket.pageUrl} className="text-link underline underline-offset-4">{ticket.pageUrl}</Link></p>}
        </div>
        {!!ticket.linkedWork?.length && <LinkedWork items={ticket.linkedWork} />}
        {ticket.status === "WAITING_ON_REPORTER" && (
          <p role="status" className="rounded-lg border border-destructive/40 p-3 text-sm">The team is waiting for your answer.</p>
        )}
        <section aria-labelledby="conversation-heading" className="space-y-3">
          <h2 id="conversation-heading" className="text-lg font-semibold">Conversation</h2>
          {ticket.messages?.length === 0 && <p className="text-sm text-muted-foreground">No answers yet. You'll be notified when the team writes.</p>}
          <ul className="space-y-3">
            {ticket.messages?.map((m) => <MessageItem key={m.id} message={m} />)}
          </ul>
          {ticket.canReply ? (
            <form onSubmit={onSubmit} className="space-y-2">
              <Field>
                <FieldLabel htmlFor="reply">Your reply</FieldLabel>
                <Textarea id="reply" rows={4} value={body} onChange={(e) => setBody(e.target.value)}
                          aria-invalid={(long && textLength(body) > 5000) || undefined} aria-describedby={long && textLength(body) > 5000 ? "reply-count reply-error" : "reply-count"} />
                <CharacterCount id="reply-count" length={textLength(body)} limit={5000} />
                {long && textLength(body) > 5000 && <span id="reply-error" className="text-xs font-medium text-destructive-ink">{overLimitError(textLength(body), 5000)}</span>}
              </Field>
              <Button type="submit" disabled={!body.trim() || reply.isPending}>Send reply</Button>
            </form>
          ) : (
            <p className="text-sm text-muted-foreground">
              This ticket is closed. <Link to="/support/new" className="text-link underline underline-offset-4">Send a new one</Link> if you need more help.
            </p>
          )}
        </section>
      </div>
    </>
  );
}
