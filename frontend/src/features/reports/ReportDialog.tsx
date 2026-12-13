import { useState } from "react";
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

const REASONS: { value: ReportReason; label: string }[] = [
  { value: "SPAM", label: "Spam or advertising" },
  { value: "HARASSMENT", label: "Harassment or bullying" },
  { value: "INAPPROPRIATE", label: "Inappropriate or offensive" },
  { value: "OTHER", label: "Something else" },
];

/** The report form: a reason and optional details. Loaded when it first opens (ReportButton.tsx, E43-S03b). */
export function ReportDialog({ targetType, targetId, toAdmins = false, open, onOpenChange: setOpen }: {
  targetType: ReportTarget; targetId: string; toAdmins?: boolean; open: boolean; onOpenChange: (open: boolean) => void;
}) {
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [details, setDetails] = useState("");
  const [long, setLong] = useState(false);                 // FM-1: tried to send a text over the limit
  const file = useFileReport();
  const what = WHAT[targetType];

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!reason) return;
    if (textLength(details.trim()) > 1000) { setLong(true); document.getElementById("report-details")?.focus(); return; }   // FM-1
    file.mutate({ targetType, targetId, reason, details: details.trim() || undefined }, {
      onSuccess: () => { setOpen(false); toast.success("Thanks for telling us. The people who look after this will review it."); },
      onError: (error) => {
        if (error instanceof ApiError && error.code === "ALREADY_REPORTED") { setOpen(false); toast.info?.(error.message); return; }
        toastError(error, "send the report");
      },
    });
  }

  return (
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <form onSubmit={submit} className="space-y-4">
            <DialogHeader>
              <DialogTitle>Report this {what}</DialogTitle>
              <DialogDescription>
                {toAdmins || targetType === "USER" || targetType === "DIRECT_MESSAGE" || targetType === "PROFILE_PICTURE" ? "The platform's admins will look at it." : "The club's moderators will look at it."} They
                won't tell anyone who reported it.
              </DialogDescription>
            </DialogHeader>
            <RadioFieldset legend="Why?" value={reason} onValueChange={(next) => setReason(next as typeof reason)}>
              {REASONS.map((r) => <RadioOption key={r.value} value={r.value} label={r.label} />)}
            </RadioFieldset>
            <a href="/rules" target="_blank" rel="noopener" className="text-link block text-xs underline underline-offset-4">
              Read the community rules
            </a>
            <Field>
              <FieldLabel htmlFor="report-details">Anything else they should know? (optional)</FieldLabel>
              <Textarea id="report-details" rows={3} value={details} onChange={(e) => setDetails(e.target.value)}
                        aria-invalid={(long && textLength(details.trim()) > 1000) || undefined} aria-describedby={long && textLength(details.trim()) > 1000 ? "report-details-count report-details-error" : "report-details-count"} />
              <CharacterCount id="report-details-count" length={textLength(details.trim())} limit={1000} />
              {long && textLength(details.trim()) > 1000 && <span id="report-details-error" className="text-xs font-medium text-destructive-ink">{overLimitError(textLength(details.trim()), 1000)}</span>}
            </Field>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={!reason || file.isPending}>Send report</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
  );
}
