import { useEffect, useState } from "react";
import { usePageTitle } from "@/shared/lib/usePageTitle";
import { PAGE_TITLES } from "@/shared/lib/pageTitles";
import { useHydrated } from "@/shared/lib/useHydrated";
import { readPerson, writePerson } from "@/shared/lib/personStorage";
import { signedInAs } from "@/shared/lib/signedInAs";
import { useMe } from "@/features/auth";
import { useLeaveConfirm } from "@/shared/ui/LeaveConfirm";
import { useUnsaved } from "@/shared/lib/unsaved";
import { Link, useNavigate, useSearchParams } from "@/shared/navigation";
import { cn } from "@/shared/lib/utils";
import { Button, buttonVariants } from "@/shared/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Textarea } from "@/shared/ui/textarea";
import { type TicketType, useSubmitTicket } from "./api";
import { TICKET_TYPES } from "./ticketTypes";
import { Checkbox } from "@/shared/ui/checkbox";
import { Radio, RadioFieldset } from "@/shared/ui/radio-group";
import { CharacterCount, overLimitError, textLength } from "@/shared/ui/CharacterCount";
import { toastError } from "@/shared/ui/toastError";
import { ApiError } from "@/shared/api/errors";
import { XIcon } from "lucide-react";
import { formatDateTime } from "@/shared/lib/dates";
import { requestRef } from "./requestRef";

/**
 * HQ-1: the daily limit, with the number the server set (its `limit`, else the one its detail names). Anything else
 * is null.
 */
/** F399-10: the server's daily limit, for a refusal that doesn't say it. */
const DAILY_LIMIT = 10;

export function limitReached(error: unknown): string | null {
  if (!(error instanceof ApiError) || error.code !== "TICKET_LIMIT_REACHED") return null;
  const n = (error.problem as { limit?: number } | null)?.limit ?? Number(error.problem?.detail?.match(/\d+/)?.[0]);
  return `You've sent ${n || DAILY_LIMIT} requests today. Try again tomorrow, or add to one you've already sent.`;
}

type Sent = { key: "page" | "time" | "browser" | "errorId"; label: string; value: string };

/** HR-3: "Sent with your request", what "Tell us about it" brought, each with a remove ×. */
function SentWith({ items, onRemove }: { items: (Sent | false | undefined | "")[]; onRemove: (key: Sent["key"]) => void }) {
  const shown = items.filter((item): item is Sent => !!item);
  if (!shown.length) return null;
  return (
    <section aria-labelledby="sent-with" className="space-y-2 rounded-lg border p-3 text-sm">
      <h2 id="sent-with" className="font-medium">Sent with your request</h2>
      <ul className="space-y-1">
        {shown.map(({ key, label, value }) => (
          <li key={key} className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate"><span className="text-muted-foreground">{label}:</span> {value}</span>
            <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${label}`} onClick={() => onRemove(key)}>
              <XIcon aria-hidden="true" />
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A page of this app, from ?from= (the user menu sets it): anything else is ignored. */
function appPath(value: string | null): string | null {
  const ok = value?.startsWith("/") && !value.startsWith("//") && !value.startsWith("/\\") && !value.startsWith("/support");
  return ok ? value : null;
}

/** Whether the server keeps which request a new one follows (#1463). Until then the form doesn't say it does. */
const FOLLOWS_KEPT = false;

/** /support/new (E17-S02): what it's about, a title and the details; the page it came from, if wanted. */
/** RQ-4 (#1464): the request being written, kept for this person on this device (personStorage). */
const DRAFT = "draft.support-new";                        // kept on logging out, as chat drafts (U-142 A)

export function NewTicketPage() {
  const [params] = useSearchParams();
  const from = appPath(params.get("from"));
  // "New request" on a closed request (HR-7): the new one follows it
  const follows = Number(params.get("follows")) || undefined;
  const navigate = useNavigate();
  usePageTitle(PAGE_TITLES.newRequest, PAGE_TITLES.support);         // RQ-6 (#1464)
  const submit = useSubmitTicket();
  // HR-6: "Tell us about it" chose the type and sends what happened: the time and the error ID
  const errorId = params.get("errorId")?.slice(0, 64) || undefined;
  const at = params.get("at") && !Number.isNaN(Date.parse(params.get("at")!)) ? new Date(params.get("at")!) : undefined;
  const reported = !!(errorId || at);
  const [kept, setKept] = useState({ page: true, time: true, browser: true, errorId: true });
  const initialType = TICKET_TYPES.find((t) => t.type === params.get("type"))?.type ?? null;
  const [type, setType] = useState<TicketType | null>(initialType);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  // RQ-4 (#1464, HR-3): what's written is kept on this device, this person's, until it's sent, as chat drafts are.
  // #1385: one draft per type (a bug report's never turns up in an idea), none for a request that came filled in ("Tell us
  // about it", a follow-up), and read only once the person is known (their key), never written before it's read
  const hydrated = useHydrated();
  const { data: me } = useMe();
  const prefilled = reported || !!follows;
  const draftKey = `${DRAFT}.${type ?? "none"}`;
  const [readFor, setReadFor] = useState<string | null>(null);   // the draft key already read
  const [typeRead, setTypeRead] = useState(false);
  useEffect(() => {
    if (!hydrated || !me?.id || !signedInAs() || prefilled) return;
    if (!typeRead) {                                           // the type last written in, unless the link chose one
      setTypeRead(true);
      const last = readPerson("session", DRAFT) as TicketType | null;
      if (!initialType && last && TICKET_TYPES.some((t) => t.type === last)) { setType(last); return; }
    }
    if (readFor === draftKey) return;
    setReadFor(draftKey);
    if (title.trim() || description.trim()) return;             // never over what's written
    try {
      const kept = JSON.parse(readPerson("session", draftKey) ?? "null") as { title?: string; description?: string } | null;
      if (kept) { setTitle(kept.title ?? ""); setDescription(kept.description ?? ""); }
    } catch { /* an unreadable draft is none */ }
  }, [hydrated, me?.id, prefilled, typeRead, initialType, readFor, draftKey, title, description]);
  const written = !!(title.trim() || description.trim());
  // HW-4 (#1842, #1385's per-type drafts): the text stayed in the fields on a switch and was then saved as the new type's
  // draft. Now what's written stays with its type (already saved), and the other type's draft, or nothing, comes up; text
  // written before any type was chosen goes with the first one
  const switchType = (next: TicketType | null) => {
    if (next === type) return;
    if (!prefilled && type) { setTitle(""); setDescription(""); }
    else if (!prefilled) writePerson("session", `${DRAFT}.none`, null);
    setType(next);
  };
  useEffect(() => {
    if (prefilled || readFor !== draftKey) return;
    writePerson("session", draftKey, written ? JSON.stringify({ title, description }) : null);
    if (written && type) writePerson("session", DRAFT, type);
  }, [prefilled, readFor, draftKey, written, type, title, description]);
  const [long, setLong] = useState(false);                 // FM-1: tried to send details over the limit
  const [tried, setTried] = useState(false);
  const [includePage, setIncludePage] = useState(true);
  // EF-1c (#1582): a help request being written survives logging back in
  // IV17-3 (#1385, PT-33): leaving with a request half written asks first
  const leave = useLeaveConfirm(() => !!(title.trim() || description.trim()), "Your request won't be sent.",
    { title: "Discard this request?", leave: "Discard", onLeave: () => writePerson("session", draftKey, null) });   // HR-3's words
  useUnsaved("new-request", !!(title.trim() || description.trim()), {
    snapshot: () => ({ title, description }),
    restore: (value) => { const kept = value as { title?: string; description?: string }; setTitle(kept.title ?? ""); setDescription(kept.description ?? ""); },   // rtl-ok: a type
  });
  const chosen = TICKET_TYPES.find((t) => t.type === type);

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (submit.isPending) return;                            // F399-9: aria-disabled while it sends
    // #1702 (PT-30): Send request stays pressable; what's missing is said at its field, the first one focused
    if (!type || !title.trim() || !description.trim()) {
      setTried(true);
      if (!type) document.querySelector<HTMLElement>("#ticket-type [role=radio]")?.focus();
      else document.getElementById(!title.trim() ? "ticket-title" : "ticket-description")?.focus();
      return;
    }
    if (textLength(description) > 5000) { setLong(true); document.getElementById("ticket-description")?.focus(); return; }   // FM-1
    // what happened goes at the end of the details: the request has no fields for the time and the error ID
    const context = reported ? [
      kept.time && at && `Time: ${at.toISOString()}`,
      kept.errorId && errorId && `Error ID: ${errorId}`,
    ].filter(Boolean) : [];
    submit.mutate({
      type, title,
      description: context.length ? `${description}\n\n${context.join("\n")}` : description,
      pageUrl: from && (reported ? kept.page : includePage) ? from : undefined,
      userAgent: chosen?.withBrowser && (!reported || kept.browser) ? navigator.userAgent : undefined,
      follows,
    }, {
      // HR-3: the request's page says it was sent, in a status line there, not a toast
      onSuccess: (ticket) => { leave.allow(); writePerson("session", draftKey, null); void navigate(`/support/${ticket.number}?sent=1`); },
      onError: (error) => { if (!limitReached(error)) toastError(error, "send your request"); },   // the limit is said by the button (EF-7)
    });
  }
  const limit = submit.isError ? limitReached(submit.error) : null;

  return (
    <>
      <PageHeader title={PAGE_TITLES.newRequest} description="Tell the team what's going on. You'll get their answers here and by email."
                  actions={<Link to="/support" className={buttonVariants({ variant: "outline" })}>Your requests</Link>} />
      <form onSubmit={onSubmit} className="max-w-3xl space-y-6">
        {/* #1463: no backend keeps the link yet, so the line waits for it (the request is still sent with it) */}
        {FOLLOWS_KEPT && follows && <p className="text-sm text-muted-foreground">Follows <Link to={`/support/${follows}`} className="text-link underline underline-offset-4">{requestRef(follows)}</Link></p>}
        <RadioFieldset id="ticket-type" legend="What is it about?" legendClassName="mb-3" groupClassName="grid gap-2 sm:grid-cols-2"
                       aria-invalid={(tried && !type) || undefined} aria-describedby={tried && !type ? "ticket-type-error" : undefined}
                       value={type} onValueChange={(next) => switchType(next as typeof type)}>
            {TICKET_TYPES.map(({ type: value, label, description: hint, icon: Icon }) => (
              <label key={value} className={cn("flex gap-3 rounded-lg border p-3 text-sm hover:bg-muted/50",
                "has-data-checked:border-primary has-data-checked:bg-muted/50")}>
                <Radio value={value} className="mt-0.5" />
                <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span>
                  <span className="block font-medium">{label}</span>
                  <span className="block text-muted-foreground">{hint}</span>
                </span>
              </label>
            ))}
        </RadioFieldset>
        {tried && !type && <p id="ticket-type-error" className="text-xs font-medium text-destructive-ink">Choose what it's about.</p>}
        {/* U-273 A: the approved 30-day promise for privacy requests; HQ-3: no account-deletion link in 1.5.0 */}
        {type === "PRIVACY" && (
          <p className="text-sm text-muted-foreground">
            What we keep and why is on the <Link to="/privacy" className="text-link underline underline-offset-4">privacy page</Link>. Ask
            here for a copy, a correction or deletion. We'll do it within 30 days.
          </p>
        )}
        <Field>
          <FieldLabel htmlFor="ticket-title">Title</FieldLabel>
          <Input id="ticket-title" maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)}
                 aria-invalid={(tried && !title.trim()) || undefined} aria-describedby={tried && !title.trim() ? "ticket-title-error" : undefined} />
          {tried && !title.trim() && <p id="ticket-title-error" className="text-xs font-medium text-destructive-ink">Fill this in.</p>}
          <FieldDescription>One line, for example “The Join button does nothing”.</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="ticket-description">Details</FieldLabel>
          <Textarea id="ticket-description" rows={7} value={description} onChange={(e) => setDescription(e.target.value)}
                    aria-invalid={(long && textLength(description) > 5000) || (tried && !description.trim()) || undefined}
                    aria-describedby={tried && !description.trim() ? "ticket-description-missing" : long && textLength(description) > 5000 ? "ticket-description-count ticket-description-error" : "ticket-description-count"} />
          {tried && !description.trim() && <p id="ticket-description-missing" className="text-xs font-medium text-destructive-ink">Fill this in.</p>}
          <CharacterCount id="ticket-description-count" length={textLength(description)} limit={5000} />
          {long && textLength(description) > 5000 && <span id="ticket-description-error" className="text-xs font-medium text-destructive-ink">{overLimitError(textLength(description), 5000)}</span>}
          <FieldDescription>
            {type === "BUG" ? "What you did, what you expected, and what happened instead." : "Everything the team should know."}
          </FieldDescription>
        </Field>
        {reported && (
          <SentWith items={[
            kept.page && !!from && { key: "page", label: "Page", value: from },
            kept.time && at && { key: "time", label: "Time", value: formatDateTime(at.toISOString()) },
            kept.browser && chosen?.withBrowser && { key: "browser", label: "Browser", value: navigator.userAgent },
            kept.errorId && errorId && { key: "errorId", label: "Error ID", value: errorId },
          ]} onRemove={(key) => setKept((k) => ({ ...k, [key]: false }))} />
        )}
        {from && !reported && (
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={includePage} onCheckedChange={(checked) => setIncludePage(checked)} />
            Include the page I was on: <code className="text-xs">{from}</code>
          </label>
        )}
        {chosen?.withBrowser && !reported && <p className="text-sm text-muted-foreground">Your browser's name and version are sent with it.</p>}
        {limit && (
          <p role="alert" className="text-sm">
            {limit} <Link to="/support" className="text-link underline underline-offset-4">Your requests</Link>
          </p>
        )}
        <Button type="submit" aria-disabled={submit.isPending || undefined}>
          {submit.isPending ? "Sending…" : "Send request"}
        </Button>
      </form>
      {leave.confirm}
    </>
  );
}
