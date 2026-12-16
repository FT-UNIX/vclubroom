import { toast } from "sonner";
import { useFieldFailures } from "@/shared/ui/fieldFailures";
import { CopyIcon, LinkIcon } from "lucide-react";
import { useState } from "react";
import { useOutletContext } from "@/shared/navigation";
import { formatDateTime, formatDayMonth } from "@/shared/lib/dates";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Field, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { Skeleton } from "@/shared/ui/skeleton";
import { type InviteLink, useCreateInviteLink, useInviteLinks, useRevokeInviteLink } from "./api";
import { ChoiceSelect } from "@/shared/ui/select";
import { toastError } from "@/shared/ui/toastError";
import { failedLoad } from "@/shared/ui/failedLoad";
import { copyText } from "@/shared/lib/copyText";
import { personName } from "@/shared/lib/bidi";

/** 1, 7 or 30 days, never "no expiry" (E07-S05; the design lead's check against owner decisions). */
const EXPIRIES = [
  { hours: 24, label: "1 day" },
  { hours: 168, label: "7 days" },
  { hours: 720, label: "30 days" },
];

const STATE: Record<NonNullable<InviteLink["state"]>, { label: string; variant: "secondary" | "outline" | "destructive" }> = {
  ACTIVE: { label: "Working", variant: "secondary" },
  EXPIRED: { label: "Expired", variant: "outline" },
  USED_UP: { label: "Used up", variant: "outline" },
  REVOKED: { label: "Turned off", variant: "outline" },           // SR-1 (PT-29): a normal end, like Expired
};

/**
 * Club settings › Invite links (E07-S05): members who may approve members make links that let people join at once,
 * whatever the join policy. A new link's address is shown once, right after making it.
 */
export function InviteLinksPage() {
  const club = useOutletContext<{ id?: string }>();
  const clubId = club.id ?? "";
  const linksQuery = useInviteLinks(clubId);
  const links = linksQuery.data;
  const isPending = linksQuery.isPending;
  const create = useCreateInviteLink(clubId);
  const revoke = useRevokeInviteLink(clubId);
  const [hours, setHours] = useState(168);
  const [limit, setLimit] = useState("");
  const [made, setMade] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<InviteLink | null>(null);
  const maxUses = limit.trim() ? Number(limit) : undefined;
  const limitInvalid = maxUses !== undefined && (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 1000);

  const [tried, setTried] = useState(false);                     // SR-2 (PT-30): the limit's problem shows once pressed
  // #1704: the server's limits are said at their fields too (the works-for choice can't be wrong from here)
  const failures = useFieldFailures({
    words: { maxUses: { tooLong: "Use a whole number from 1 to 1,000, or leave it empty.", invalid: "Use a whole number from 1 to 1,000, or leave it empty." } },
    ids: { maxUses: "invite-limit" },
  });
  const limitError = tried && limitInvalid ? "Use a whole number from 1 to 1,000, or leave it empty." : failures.errors.maxUses;

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (create.isPending) return;
    if (limitInvalid) {
      setTried(true);
      document.getElementById("invite-limit")?.focus();
      return;
    }
    create.mutate({ expiresInHours: hours, maxUses }, {
      onSuccess: (created) => { setMade(window.location.origin + (created.path ?? "")); setLimit(""); },
      onError: (error) => { if (!failures.show(error)) toastError(error, "make the link"); },
    });
  }

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">
        Anyone logged in who opens one of these links joins the club at once, even if the club asks for approval.
        Share them only with people you'd approve.
      </p>
      <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
        <Field className="w-auto">
          <FieldLabel htmlFor="invite-expiry">Works for</FieldLabel>
          <ChoiceSelect id="invite-expiry" value={String(hours)} onValueChange={(next) => setHours(Number(next))}
                        options={EXPIRIES.map((e) => ({ value: String(e.hours), label: e.label }))} />
        </Field>
        <Field className="w-36">
          <FieldLabel htmlFor="invite-limit">Use limit (optional)</FieldLabel>
          <Input id="invite-limit" inputMode="numeric" placeholder="No limit" value={limit} aria-invalid={!!limitError || undefined}
                 aria-describedby={limitError ? "invite-limit-error" : undefined}
                 onChange={(event) => { setLimit(event.target.value); failures.clear("maxUses"); }} />
          {limitError && <p id="invite-limit-error" className="text-xs font-medium text-destructive-ink">{limitError}</p>}
        </Field>
        <Button type="submit" aria-disabled={create.isPending || undefined}><LinkIcon aria-hidden="true" /> Make a link</Button>
      </form>
      {/* DV2-9 (R8B-8): a link posted in a channel gets opened for weeks */}
      <p className="-mt-3 text-xs text-muted-foreground">Posting it on Discord or WhatsApp? Choose 30 days.</p>
      {made && (
        <div role="status" className="space-y-2 rounded-lg border p-3">
          <p className="text-sm font-medium">Your new link (copy it now: it won't be shown again)</p>
          <div className="flex gap-2">
            <Input id="new-invite-link" readOnly aria-label="New invite link" value={made} onFocus={(event) => event.target.select()} />
            <Button variant="outline" onClick={() => void copyText(made, "Link", { select: "new-invite-link" })}>
              <CopyIcon aria-hidden="true" /> Copy
            </Button>
          </div>
        </div>
      )}
      {isPending ? <Skeleton className="h-24" /> : failedLoad(linksQuery, "invite links", { compact: true }) ?? (!links?.length ? (
        <EmptyState icon={LinkIcon} title="No invite links" description="Links you make appear here, with how often they were used." />
      ) : (
        <ul aria-label="Invite links" className="divide-y rounded-xl border">
          {links.map((link) => {
            const state = STATE[link.state ?? "ACTIVE"];
            return (
              <li key={link.id} className="flex flex-wrap items-center justify-between gap-3 p-3 text-sm">
                <div className="space-y-0.5">
                  <p className="flex flex-wrap items-center gap-2">
                    <Badge variant={state.variant}>{state.label}</Badge>
                    <span>{link.uses ?? 0}{link.maxUses ? ` of ${link.maxUses}` : ""} {(link.uses ?? 0) === 1 && !link.maxUses ? "use" : "uses"}</span>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {/* #1486: a link Clubroom turned off for safety says so, never why it may have leaked */}
                    {link.turnedOffByClubroomAt ? `Turned off by Clubroom on ${formatDayMonth(link.turnedOffByClubroomAt)}, to be safe.` : (
                      <>By <bdi translate="no">{personName(link.createdBy)}</bdi> · {link.state === "EXPIRED" ? "expired" : "until"} {link.expiresAt && formatDateTime(link.expiresAt)}</>
                    )}
                  </p>
                </div>
                {link.state === "ACTIVE" && (
                  // on a phone it sits under the link's lines, 44 px on touch
                  <div className="max-sm:basis-full">
                    <Button variant="outline" size="sm" onClick={() => setRevoking(link)}>Turn off…</Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      ))}
      {/* SR-1 (club-management.md:124, PT-29): invite links are turned off, never revoked */}
      <ConfirmDialog action="turn off the link" open={revoking !== null} title="Turn off this invite link?"
                     description="People who have it can't use it to join any more. Anyone already in stays."
                     confirmLabel="Turn off" busyLabel="Turning off…"
                     onConfirm={() => revoke.mutateAsync(revoking?.id ?? "").then(() => { toast.success("Invite link turned off."); })}
                     onClose={() => setRevoking(null)} />
    </div>
  );
}
