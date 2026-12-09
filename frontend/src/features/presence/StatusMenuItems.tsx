import { CircleIcon, MessageSquareQuoteIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/shared/ui/dialog";
import { DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel } from "@/shared/ui/dropdown-menu";
import { Input } from "@/shared/ui/input";
import { QUICK_REACTIONS } from "@/shared/ui/ReactionBar";
import { type BusyDuration, busyUntilText, type MyStatus, useMyStatus, useSaveStatus } from "./api";
import { ChoiceSelect } from "@/shared/ui/select";

const MODES = [
  { mode: "AUTO", label: "Online", hint: "Away after 10 idle minutes", className: "text-emerald-500" },
  { mode: "BUSY", label: "Busy", hint: "People see you're busy. Notifications aren't emailed, except security, support and events you're going to", className: "text-rose-500" },
  { mode: "INVISIBLE", label: "Invisible", hint: "Appear offline", className: "text-muted-foreground" },
] as const;

/** How long Busy lasts (U-18): by default until the day ends at 4 a.m. (U-04). */
const BUSY_FOR: { duration: BusyDuration; label: string }[] = [
  { duration: "1H", label: "For 1 hour" },
  { duration: "4H", label: "For 4 hours" },
  { duration: "UNTIL_4AM", label: "Until 4 a.m." },
  { duration: "UNTIL_TURNED_OFF", label: "Until I turn it off" },
];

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

/**
 * The account menu's status part (E32-S06): Online, Busy or Invisible, and a custom status, like Discord's. The custom
 * status dialog lives outside the menu (CustomStatusDialog), which closes when an item is picked.
 */
export function StatusMenuItems({ onEditCustomStatus }: { onEditCustomStatus: () => void }) {
  const { data: status } = useMyStatus();
  const save = useSaveStatus();
  const current = status?.mode ?? "AUTO";

  function choose(next: MyStatus) {
    save.mutate(next, { onError: (e) => toast.error(e.message) });
  }

  return (
    <DropdownMenuGroup>
      <DropdownMenuLabel className="text-xs">Status</DropdownMenuLabel>
      {MODES.map((m) => (
        <DropdownMenuItem key={m.mode} onClick={() => choose({ mode: m.mode, text: status?.text, emoji: status?.emoji, expiresAt: status?.expiresAt, ...(m.mode === "BUSY" ? { duration: "UNTIL_4AM" as const } : {}) })} aria-checked={current === m.mode} role="menuitemradio">
          <CircleIcon className={`fill-current ${m.className}`} />
          <span className="flex-1">{m.label}{m.mode === "BUSY" && current === "BUSY" ? ` ${busyUntilText(status)}` : ""}
            <span className="block text-xs text-muted-foreground">{m.hint}</span></span>
        </DropdownMenuItem>
      ))}
      {current === "BUSY" && (
        <div role="group" aria-label="Busy for how long" className="flex flex-wrap gap-1 px-2 pb-2 pl-8">
          {BUSY_FOR.map((b) => (
            <DropdownMenuItem key={b.duration} onClick={() => choose({ mode: "BUSY", text: status?.text, emoji: status?.emoji, expiresAt: status?.expiresAt, duration: b.duration })}
                              className="rounded-full border px-2.5 py-1 text-xs">
              {b.label}
            </DropdownMenuItem>
          ))}
        </div>
      )}
      <DropdownMenuItem onClick={onEditCustomStatus}>
        <MessageSquareQuoteIcon />
        <span className="truncate">{status?.text || status?.emoji ? `${status.emoji ?? ""} ${status.text ?? ""}` : "Set a custom status"}</span>
      </DropdownMenuItem>
    </DropdownMenuGroup>
  );
}

/** Text, an emoji and when it clears; rendered next to the account menu, not inside it. */
export function CustomStatusDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data: status } = useMyStatus(open);
  const save = useSaveStatus();
  const onSave = (next: MyStatus) => save.mutate(next, { onError: (e) => toast.error(e.message) });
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
