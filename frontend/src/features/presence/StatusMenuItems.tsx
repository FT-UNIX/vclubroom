import { CircleIcon, MessageSquareQuoteIcon } from "lucide-react";
import { toast } from "sonner";
import { DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel } from "@/shared/ui/dropdown-menu";
import { type BusyDuration, busyUntilText, type MyStatus, useMyStatus, useSaveStatus } from "./api";
import { describeError } from "@/shared/api/errors";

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

/**
 * The account menu's status part (E32-S06): Online, Busy or Invisible, and a custom status, like Discord's. The custom
 * status dialog lives outside the menu (CustomStatusDialog), which closes when an item is picked.
 */
export function StatusMenuItems({ onEditCustomStatus }: { onEditCustomStatus: () => void }) {
  const { data: status } = useMyStatus();
  const save = useSaveStatus();
  const current = status?.mode ?? "AUTO";

  function choose(next: MyStatus) {
    save.mutate(next, { onError: (e) => toast.error(describeError(e)) });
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
