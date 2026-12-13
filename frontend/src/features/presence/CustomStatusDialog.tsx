import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { QUICK_REACTIONS } from "@/shared/ui/ReactionBar";
import { ChoiceSelect } from "@/shared/ui/select";
import { type MyStatus, useMyStatus, useSaveStatus } from "./api";
import { describeError } from "@/shared/api/errors";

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
  if (option.ms === -1) {
    const end = new Date();
    end.setHours(23, 59, 59, 0);
    return end.toISOString();
  }
  return new Date(Date.now() + option.ms).toISOString();
}

/** Text, an emoji and when it clears; rendered next to the account menu, not inside it. */
export function CustomStatusDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data: status } = useMyStatus(open);
  const save = useSaveStatus();
  const onSave = (next: MyStatus) => save.mutate(next, { onError: (e) => toast.error(describeError(e)) });
  const [text, setText] = useState(status?.text ?? "");
  const [emoji, setEmoji] = useState(status?.emoji ?? "");
  const [clear, setClear] = useState<(typeof CLEAR_AFTER)[number]["id"]>("today");
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Custom status</DialogTitle>
          <DialogDescription>Tell people what you're up to. It shows on your profile and next to your name.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div role="group" aria-label="Emoji" className="flex flex-wrap gap-1">
            {["📚", "💻", "🎮", "☕", "🏃", "🎉", ...QUICK_REACTIONS.slice(0, 2)].map((e) => (
              <button key={e} type="button" aria-pressed={emoji === e} onClick={() => setEmoji(emoji === e ? "" : e)}
                      className={`rounded-md px-2 py-1 text-lg hover:bg-muted ${emoji === e ? "bg-muted ring-2 ring-primary" : ""}`}>{e}</button>
            ))}
          </div>
          <Input aria-label="Status text" placeholder="Studying for exams" maxLength={80} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="flex items-center justify-between gap-2 text-sm">
            <span aria-hidden="true">Clear after</span>
            <ChoiceSelect aria-label="Clear after" value={clear} onValueChange={(next) => next && setClear(next)}
                          options={CLEAR_AFTER.map((c) => ({ value: c.id, label: c.label }))} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => { onSave({ mode: status?.mode ?? "AUTO" }); onClose(); }}>Clear status</Button>
          <Button disabled={!text.trim() && !emoji} onClick={() => {
            onSave({ mode: status?.mode ?? "AUTO", text: text.trim() || undefined, emoji: emoji || undefined, expiresAt: expiry(clear) });
            onClose();
          }}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
