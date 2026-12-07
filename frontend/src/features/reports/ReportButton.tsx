import { FlagIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ApiError } from "@/shared/api/errors";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/shared/ui/dialog";
import { Field, FieldLabel } from "@/shared/ui/field";
import { Textarea } from "@/shared/ui/textarea";
import { type ReportReason, type ReportTarget, useFileReport } from "./api";

const REASONS: { value: ReportReason; label: string }[] = [
  { value: "SPAM", label: "Spam or advertising" },
  { value: "HARASSMENT", label: "Harassment or bullying" },
  { value: "INAPPROPRIATE", label: "Inappropriate or offensive" },
  { value: "OTHER", label: "Something else" },
];

const WHAT: Record<ReportTarget, string> = { POST: "post", COMMENT: "comment", MESSAGE: "message", USER: "person", DIRECT_MESSAGE: "message",
  COMMUNITY_POST: "post", ROOM_MESSAGE: "message", EMOJI: "emoji", PROFILE_PICTURE: "picture" };

/**
 * Report (E25-S02): a reason and optional details. Content in a club goes to its moderators, people to the platform's
 * admins; the reported person never learns who reported them. variant "icon" for card headers, "link" next to Edit.
 */
export function ReportButton({ targetType, targetId, variant = "link", toAdmins = false }: {
  targetType: ReportTarget; targetId: string; variant?: "link" | "icon";
  toAdmins?: boolean;                      // E39-S02: platform-level content outside clubs (a Community emoji): "Report to admins"
}) {
  const [open, setOpen] = useState(false);
  const what = WHAT[targetType];
  return (
    <>
      {variant === "icon"
        ? <Button variant="ghost" size="icon-sm" aria-label={`Report ${what}`} onClick={() => setOpen(true)}><FlagIcon /></Button>
        : <Button variant="link" size="sm" className="h-auto px-0 text-xs text-muted-foreground" onClick={() => setOpen(true)}>{toAdmins ? "Report to admins" : "Report"}</Button>}
      <ReportDialog targetType={targetType} targetId={targetId} toAdmins={toAdmins} open={open} onOpenChange={setOpen} />
    </>
  );
}

/** The report form on its own, for menus that open it (E42-S02: the profile's "…" menu). */
export function ReportDialog({ targetType, targetId, toAdmins = false, open, onOpenChange: setOpen }: {
  targetType: ReportTarget; targetId: string; toAdmins?: boolean; open: boolean; onOpenChange: (open: boolean) => void;
}) {
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [details, setDetails] = useState("");
  const file = useFileReport();
  const what = WHAT[targetType];

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!reason) return;
    file.mutate({ targetType, targetId, reason, details: details.trim() || undefined }, {
      onSuccess: () => { setOpen(false); toast.success("Thanks for telling us. The people who look after this will review it."); },
      onError: (error) => {
        if (error instanceof ApiError && error.code === "ALREADY_REPORTED") { setOpen(false); toast.info?.(error.message); return; }
        toast.error(error.message);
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
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Why?</legend>
              {REASONS.map((r) => (
                <label key={r.value} className="flex items-center gap-2 text-sm">
                  <input type="radio" name="reason" value={r.value} checked={reason === r.value} onChange={() => setReason(r.value)} />
                  {r.label}
                </label>
              ))}
            </fieldset>
            <a href="/rules" target="_blank" rel="noopener" className="block text-xs text-muted-foreground underline underline-offset-4">
              Read the community rules
            </a>
            <Field>
              <FieldLabel htmlFor="report-details">Anything else they should know? (optional)</FieldLabel>
              <Textarea id="report-details" rows={3} maxLength={1000} value={details} onChange={(e) => setDetails(e.target.value)} />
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
