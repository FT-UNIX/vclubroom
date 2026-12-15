import { cn } from "@/shared/lib/utils";
import { busyUntilText } from "./api";
import type { Presence } from "./api";

type State = NonNullable<Presence["state"]> | "INVISIBLE";

const LOOK: Record<State, { label: string; colour: string }> = {
  ONLINE: { label: "Online", colour: "fill-live" },            // IV19-1: tokens, 3:1 or more in both themes
  AWAY: { label: "Away", colour: "fill-warning" },
  BUSY: { label: "Busy", colour: "fill-destructive" },
  OFFLINE: { label: "Offline", colour: "fill-muted-foreground/60" },
  INVISIBLE: { label: "Invisible", colour: "fill-muted-foreground/60" },
};

/**
 * Someone's presence (E32-S06) as a dot, in shapes as well as colours so it reads without colour (E44-S01, ST-2):
 * Online a filled dot, Away a crescent, Busy a dot with a bar, Offline (or my own Invisible) a hollow ring. Named for
 * screen readers and on hover; label overrides the name (my own badge says "Busy until 16:00").
 */
export function PresenceDot({ presence, state, label, className, silent = false }: {
  presence?: Presence; state?: State; label?: string; className?: string;
  /** R7F-19: the same word is written next to it, so a screen reader skips the dot. */
  silent?: boolean;
}) {
  const s: State = state ?? presence?.state ?? "OFFLINE";
  const look = LOOK[s];
  // FC-10 (#1190): "Busy until 18:00" to the people allowed to see it (the server sends the end only to them)
  const name = label ?? (s === "BUSY" && presence?.busyUntil ? `Busy ${busyUntilText(presence)}` : look.label);
  return (
    <span {...(silent ? { "aria-hidden": true } : { role: "img", "aria-label": name })} title={name} data-state={s}
          className={cn("inline-block size-2.5 shrink-0 rounded-full bg-background ring-2 ring-background", className)}>
      <svg viewBox="0 0 10 10" aria-hidden="true" className="block size-full">
        {s === "OFFLINE" || s === "INVISIBLE" ? (
          <circle cx="5" cy="5" r="3.6" className={cn("fill-none stroke-muted-foreground/70")} strokeWidth="2.2" />
        ) : (
          <>
            <circle cx="5" cy="5" r="5" className={look.colour} />
            {s === "AWAY" && <circle cx="2.6" cy="2.6" r="3.2" className="fill-background" />}
            {s === "BUSY" && <rect x="2" y="4" width="6" height="2" rx="1" className="fill-background" />}
          </>
        )}
      </svg>
    </span>
  );
}

/** "📚 Exams", when someone has a custom status. */
export function CustomStatus({ presence, className }: { presence?: Presence; className?: string }) {
  if (!presence?.text && !presence?.emoji) return null;
  return <span className={cn("text-sm text-muted-foreground", className)}>{presence.emoji} {presence.text}</span>;
}

export function presenceLabel(presence?: Presence) {
  if (presence?.state === "BUSY" && presence.busyUntil) return `Busy ${busyUntilText(presence)}`;   // FC-10
  return LOOK[presence?.state ?? "OFFLINE"].label;
}
