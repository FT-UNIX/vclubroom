import { Fragment } from "react";
import { CircleIcon, MessageSquareQuoteIcon } from "lucide-react";
import { DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel } from "@/shared/ui/dropdown-menu";
import { type BusyDuration, busyUntilText, type MyStatus, useMyStatus, useSaveStatus } from "./api";
import { toastError } from "@/shared/ui/toastError";
import { useLisbonNote } from "@/shared/lib/useLisbonNote";

const MODES = [
  { mode: "AUTO", label: "Online", hint: "Away after 10 idle minutes", className: "text-live-ink" },
  { mode: "BUSY", label: "Busy", hint: "People see you're Busy. Phone notifications and emails wait, except security notices, Help & feedback replies, events you're going to and things waiting on your decision.", className: "text-destructive" },
  { mode: "INVISIBLE", label: "Invisible", hint: "You'll look offline. Your status is hidden too.", className: "text-muted-foreground" },
] as const;

/** How long Busy lasts (U-18): by default until the day ends at 04:00 (U-04). */
const BUSY_FOR: { duration: BusyDuration; label: string }[] = [
  { duration: "1H", label: "For 1 hour" },
  { duration: "4H", label: "For 4 hours" },                     // U-18
  { duration: "UNTIL_4AM", label: "Until 04:00" },
  { duration: "TOMORROW_18", label: "Until tomorrow at 18:00" },
  { duration: "UNTIL_TURNED_OFF", label: "Until I turn it off" },
];

/**
 * The account menu's status part (E32-S06): Online, Busy or Invisible, and a custom status, like Discord's. The custom
 * status dialog lives outside the menu (CustomStatusDialog), which closes when an item is picked.
 */
export function StatusMenuItems({ onEditCustomStatus, onChooseBusyDate, admin = false }: {
  onEditCustomStatus: () => void;
  /** SM-3: admins' health alerts get through Busy too, and the line says so. */
  admin?: boolean;
  /** FC-2: "Choose a date…" opens the date dialog, which outlives the menu. */
  onChooseBusyDate?: () => void;
}) {
  const { data: status } = useMyStatus();
  const save = useSaveStatus();
  const current = status?.mode ?? "AUTO";
  const lisbon = useLisbonNote();                                   // PT-28: "(Lisbon time)" once per screen

  function choose(next: MyStatus) {
    save.mutate(next, { onError: (e) => toastError(e, "change your status") });
  }

  return (
    <DropdownMenuGroup>
      <DropdownMenuLabel className="text-xs">Status</DropdownMenuLabel>
      {MODES.map((m) => (
        <DropdownMenuItem key={m.mode} // FC-1 (#1190): tapping a row never sends a duration; only picking how long does, so Busy keeps its end
                          onClick={() => choose({ mode: m.mode, text: status?.text, emoji: status?.emoji, expiresAt: status?.expiresAt })} aria-checked={current === m.mode} role="menuitemradio">
          <CircleIcon className={`fill-current ${m.className}`} />
          <span className="flex-1">{m.label}{m.mode === "BUSY" && current === "BUSY" ? ` ${busyUntilText(status)}${status?.busyUntil ? lisbon : ""}` : ""}
            <span className="block text-xs text-muted-foreground">{m.hint}</span></span>
        </DropdownMenuItem>
      ))}
      {current === "BUSY" && (
        // UXM-87 (FC-3): what still gets through, once, under Busy (the friends you pick come with FC-9's list)
        <p className="px-2 pb-1 pl-8 text-xs text-muted-foreground">
          While you're Busy, only what changes your day gets through: security notices, reminders and changes for events
          you're going to, things waiting on your decision{admin ? ", Help & feedback replies, and health alerts" : ", and Help & feedback replies"}.
        </p>
      )}
      {current === "BUSY" && (
        <div role="group" aria-label="Busy for how long" className="flex flex-wrap gap-1 px-2 pb-2 pl-8">
          {BUSY_FOR.map((b) => (
            <Fragment key={b.duration}>
              {/* F378-2 (FC-2 :11): "Choose a date…" comes before "Until I turn it off" */}
              {b.duration === "UNTIL_TURNED_OFF" && onChooseBusyDate && (
                <DropdownMenuItem onClick={onChooseBusyDate} className="rounded-full border px-2.5 py-1 text-xs">Choose a date…</DropdownMenuItem>
              )}
              <DropdownMenuItem onClick={() => choose({ mode: "BUSY", text: status?.text, emoji: status?.emoji, expiresAt: status?.expiresAt, duration: b.duration })}
                                className="rounded-full border px-2.5 py-1 text-xs">
                {b.label}
              </DropdownMenuItem>
            </Fragment>
          ))}
        </div>
      )}
      <DropdownMenuItem onClick={onEditCustomStatus}>
        <MessageSquareQuoteIcon />
        <span dir="auto" className="truncate">{status?.text || status?.emoji ? `${status.emoji ?? ""} ${status.text ?? ""}` : "Set a custom status"}</span>
      </DropdownMenuItem>
    </DropdownMenuGroup>
  );
}
