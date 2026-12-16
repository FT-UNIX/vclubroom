import { ExternalLinkIcon } from "lucide-react";
import { useUnsaved } from "@/shared/lib/unsaved";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { ApiError } from "@/shared/api/errors";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/shared/ui/dialog";
import { Field, FieldLabel } from "@/shared/ui/field";
import { Textarea } from "@/shared/ui/textarea";
import { type ReportReason, type ReportTarget, useFileReport } from "./api";
import { RadioFieldset, RadioOption } from "@/shared/ui/radio-group";
import { WHAT } from "./ReportButton";
import { CharacterCount, overLimitError, textLength } from "@/shared/ui/CharacterCount";
import { toastError } from "@/shared/ui/toastError";
import { useDiscardGuard } from "@/shared/ui/discardGuard";

const REASONS: { value: ReportReason; label: string }[] = [
  { value: "SPAM", label: "Spam or advertising" },
  { value: "HARASSMENT", label: "Harassment or bullying" },
  { value: "INAPPROPRIATE", label: "Inappropriate or offensive" },
  { value: "OTHER", label: "Something else" },
];

/** The report form: a reason and optional details. Loaded when it first opens (ReportButton.tsx, E43-S03b). */
export function ReportDialog({ targetType, targetId, toAdmins = false, open, onOpenChange: setOpen, finalFocus }: {
  targetType: ReportTarget; targetId: string; toAdmins?: boolean; open: boolean; onOpenChange: (open: boolean) => void;
  /** A2-24 (#1778): where focus goes on close, when what opened it is gone (a menu item). */
  finalFocus?: () => HTMLElement | null;
}) {
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [details, setDetails] = useState("");
  const [noReason, setNoReason] = useState(false);
  const reasons = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);                 // FM-1: tried to send a text over the limit
  useUnsaved("report", !!(reason || details.trim()));     // EF-1c (#1582): Log in opens in a new tab while it's filled in
  const file = useFileReport();
  const what = WHAT[targetType];
  // PT-33 (#1638): a reason picked or details typed aren't lost without asking
  const guard = useDiscardGuard({ changed: reason !== null || details.trim() !== "", line: "Your report won't be sent.", close: () => setOpen(false) });

  function submit(event: React.FormEvent) {
    event.preventDefault();
    // KA-5: Send report stays enabled; without a reason it says why under the question and goes to the first choice
    if (!reason) {
      setNoReason(true);
      reasons.current?.querySelector<HTMLElement>('[role="radio"]')?.focus();
      return;
    }
    if (textLength(details.trim()) > 1000) { setLong(true); document.getElementById("report-details")?.focus(); return; }   // FM-1
    file.mutate({ targetType, targetId, reason, details: details.trim() || undefined }, {
      onSuccess: () => { setOpen(false); toast.success("Thanks for telling us. The people who look after this will review it."); },
      onError: (error) => {
        if (error instanceof ApiError && error.code === "ALREADY_REPORTED") { setOpen(false); toast.info?.("You've already reported this. Moderators will look at it."); return; }
        toastError(error, "send the report");
      },
    });
  }

  return (
    <>
      <Dialog open={open} onOpenChange={guard.onOpenChange}>
        <DialogContent finalFocus={finalFocus}>
          <form onSubmit={submit} className="space-y-4">
            <DialogHeader>
              <DialogTitle>Report this {what}</DialogTitle>
              <DialogDescription>
                {toAdmins || targetType === "USER" || targetType === "DIRECT_MESSAGE" || targetType === "PROFILE_PICTURE" ? "The platform's admins will look at it." : "The club's moderators will look at it."} They
                won't tell anyone who reported it.
              </DialogDescription>
            </DialogHeader>
            <div ref={reasons}>
              <RadioFieldset legend="Why?" value={reason} onValueChange={(next) => { setReason(next as typeof reason); setNoReason(false); }}
                             aria-describedby={noReason ? "report-why-error" : undefined} aria-invalid={noReason || undefined}>
                {REASONS.map((r) => <RadioOption key={r.value} value={r.value} label={r.label} />)}
              </RadioFieldset>
              {noReason && <p id="report-why-error" role="alert" className="mt-1 text-sm text-destructive-ink">Choose why.</p>}
            </div>
            {/* KA-6: says it opens a new tab, so the report isn't lost */}
            <a href="/rules" target="_blank" rel="noopener" className="text-link inline-flex items-center gap-1 text-xs underline underline-offset-4">
              {/* the space sits outside the span: a name trims each element's own text, so " (opens" lost its space */}
              Read the community rules{" "}<span className="sr-only">(opens in a new tab)</span><ExternalLinkIcon aria-hidden="true" className="size-3" />
            </a>
            <Field>
              <FieldLabel htmlFor="report-details">Anything else they should know? (optional)</FieldLabel>
              <Textarea id="report-details" rows={3} value={details} onChange={(e) => setDetails(e.target.value)}
                        aria-invalid={(long && textLength(details.trim()) > 1000) || undefined} aria-describedby={long && textLength(details.trim()) > 1000 ? "report-details-count report-details-error" : "report-details-count"} />
              <CharacterCount id="report-details-count" length={textLength(details.trim())} limit={1000} />
              {long && textLength(details.trim()) > 1000 && <span id="report-details-error" className="text-xs font-medium text-destructive-ink">{overLimitError(textLength(details.trim()), 1000)}</span>}
            </Field>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={guard.requestClose}>Cancel</Button>
              <Button type="submit" busy={file.isPending}>Send report</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {guard.confirm}
    </>
  );
}
