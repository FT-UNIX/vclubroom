import { useEffect, useState } from "react";
import { useFieldFailures } from "@/shared/ui/fieldFailures";
import { HIT_AREA_44 } from "@/shared/ui/hitArea";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { QUICK_REACTIONS } from "@/shared/ui/ReactionBar";
import { ChoiceSelect } from "@/shared/ui/select";
import { type MyStatus, useMyStatus, useSaveStatus } from "./api";
import { toastError } from "@/shared/ui/toastError";
import { campusDayEnd } from "@/shared/lib/dates";
import { useDiscardGuard } from "@/shared/ui/discardGuard";

const CLEAR_AFTER = [
  { id: "30m", label: "30 minutes", ms: 30 * 60_000 },
  { id: "1h", label: "1 hour", ms: 60 * 60_000 },
  { id: "4h", label: "4 hours", ms: 4 * 60 * 60_000 },
  { id: "today", label: "Today", ms: -1 },
  { id: "never", label: "Don't clear", ms: 0 },
] as const;

function expiry(choice: (typeof CLEAR_AFTER)[number]["id"]): string | undefined {
  const option = CLEAR_AFTER.find((c) => c.id === choice)!;
  if (option.ms === 0) return undefined;
  if (option.ms === -1) return campusDayEnd();               // PT-28: "Today" ends at 04:00 Lisbon time (CA)
  return new Date(Date.now() + option.ms).toISOString();
}

/**
 * Text, an emoji and when it clears; rendered next to the account menu, not inside it. R7E-2 (#1221): nothing can be
 * saved until the current status has loaded (a guessed "AUTO" turned Invisible or Busy off), and the dialog stays
 * open until the save succeeds, so a failed save keeps what was typed.
 */
export function CustomStatusDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data: status, isError, refetch } = useMyStatus(open);
  // #963: the fields start from the current status every time it opens, not from the last time's
  const [opening, setOpening] = useState(0);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setOpening((n) => n + 1);
  }
  // PT-33 (#1638): a new status isn't dropped without asking
  const [changed, setChanged] = useState(false);
  const close = () => { setChanged(false); onClose(); };
  const guard = useDiscardGuard({ changed, line: "Your new status won't be saved.", close });
  return (
    <>
    <Dialog open={open} onOpenChange={guard.onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Custom status</DialogTitle>
          <DialogDescription>Tell people what you're up to. It shows on your profile and next to your name.</DialogDescription>
        </DialogHeader>
        {status ? <StatusForm key={opening} status={status} onClose={close} onChanged={setChanged} />
          : isError ? <p role="alert" className="text-sm">Couldn't load your status. <Button variant="link" className={`h-auto p-0 ${HIT_AREA_44}`} onClick={() => void refetch()}>Try again</Button></p>
          : <div aria-busy="true" className="h-32 animate-pulse rounded-md bg-muted" />}
      </DialogContent>
    </Dialog>
    {guard.confirm}
    </>
  );
}

/** Mounted once the status is in, so the fields start from it. */
function StatusForm({ status, onClose, onChanged }: { status: MyStatus; onClose: () => void; onChanged: (changed: boolean) => void }) {
  const save = useSaveStatus();
  const saving = save.isPending;
  const [text, setText] = useState(status.text ?? "");
  const [emoji, setEmoji] = useState(status.emoji ?? "");
  const [empty, setEmpty] = useState(false);
  const [clear, setClear] = useState<(typeof CLEAR_AFTER)[number]["id"]>("today");
  const [firstClear] = useState(clear);                 // what clear-after showed when it opened, like the text and emoji
  const changed = text.trim() !== (status.text ?? "").trim() || emoji !== (status.emoji ?? "") || clear !== firstClear;
  useEffect(() => onChanged(changed), [changed, onChanged]);
  // the mode stays what it is (Invisible, Busy and its end); only the custom part changes
  // #1704 (PT-31): a status the server finds too long is said under the text, keeping it
  const failures = useFieldFailures({
    words: { text: { tooLong: "Use 80 characters or fewer." } },
    codes: { STATUS_TEXT_TOO_LONG: ["text", "Use 80 characters or fewer."] },
    ids: { text: "status-text" },
  });
  const textError = empty ? "Write a status or pick an emoji." : failures.errors.text;
  const onSave = (next: Omit<MyStatus, "mode">) => save.mutate({ mode: status.mode, ...next }, {
    onSuccess: onClose, onError: (e) => { if (!failures.show(e)) toastError(e, "save your status"); },
  });
  return (
    <>
      <div className="space-y-3">
        <div role="group" aria-label="Emoji" className="flex flex-wrap gap-1">
          {["📚", "💻", "🎮", "☕", "🏃", "🎉", ...QUICK_REACTIONS.slice(0, 2)].map((e) => (
            <button key={e} type="button" aria-pressed={emoji === e} onClick={() => setEmoji(emoji === e ? "" : e)}
                    className={`rounded-md px-2 py-1 text-lg hover:bg-muted ${emoji === e ? "bg-muted ring-2 ring-primary" : ""}`}>{e}</button>
          ))}
        </div>
        <Input id="status-text" aria-label="Status text" placeholder="Studying for exams" maxLength={80} value={text}
               aria-invalid={!!textError || undefined} aria-describedby={textError ? "status-text-error" : undefined}
               onChange={(e) => { setText(e.target.value); setEmpty(false); failures.clear("text"); }} />
        {textError && <p id="status-text-error" className="text-xs font-medium text-destructive-ink">{textError}</p>}
        <div className="flex items-center justify-between gap-2 text-sm">
          <span aria-hidden="true">Clear after</span>
          <ChoiceSelect aria-label="Clear after" value={clear} onValueChange={(next) => next && setClear(next)}
                        options={CLEAR_AFTER.map((c) => ({ value: c.id, label: c.label }))} />
        </div>
      </div>
      <DialogFooter>
        {/* FC2-5: aria-disabled while saving, so focus stays; an empty status still can't be saved */}
        <Button variant="ghost" aria-disabled={saving || undefined} onClick={() => { if (!saving) onSave({}); }}>Clear status</Button>
        {/* #1702 (PT-30): pressable; an empty status is said under the text field */}
        <Button aria-disabled={saving || undefined} onClick={() => {
          if (saving) return;
          if (!text.trim() && !emoji) { setEmpty(true); document.getElementById("status-text")?.focus(); return; }
          onSave({ text: text.trim() || undefined, emoji: emoji || undefined, expiresAt: expiry(clear) });
        }}>Save</Button>
      </DialogFooter>
    </>
  );
}
