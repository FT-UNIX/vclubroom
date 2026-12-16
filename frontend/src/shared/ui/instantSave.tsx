import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { Switch } from "@/shared/ui/switch";

/**
 * SM-2, F373-1: a failed instant save names the setting: "Couldn't save “Show when I'm typing”." The control still
 * shows the saved value; the Try again action tries the same change again, so the text doesn't say it.
 */
export function savingFailed(what: string | undefined, retry: () => void) {
  toast.error(what ? `Couldn't save “${what}”.` : "Couldn't save.", { action: { label: "Try again", onClick: retry } });
}

/**
 * SM-2: "Saved." beside an instant control for 2 s, read out politely. The live region stays in the page, so each
 * save is announced; `run` waits for the server, then says Saved. or offers Try again.
 */
export function useInstantSave(what?: string) {
  const [shown, setShown] = useState(false);
  const [saves, setSaves] = useState(0);              // F373-3: each save's "Saved." is a new node, so two quick ones are both read
  const [pending, setPending] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const run = (save: () => Promise<unknown>) => {
    setPending(true);
    setShown(false);
    save().then(() => {
      setSaves((n) => n + 1);
      setShown(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setShown(false), 2000);
    }, () => savingFailed(what, () => run(save))).finally(() => setPending(false));
  };
  // DP-3 (#1822): its own weight, so "Saved." reads the same beside a radio and beside a switch's semibold label
  const note = <span role="status" className="text-xs font-normal text-muted-foreground">{shown && <span key={saves}>Saved.</span>}</span>;
  return { run, pending, note };
}

/**
 * SM-2's switch row: the label (medium) with its help under it, the switch on the right, named by the label
 * (aria-labelledby, R7B-10), and Saved. or Try again once the server answers. The switch shows what the server has.
 */
export function SettingSwitch({ label, help, checked, disabled, save, dim = false }: {
  label: ReactNode;
  help?: ReactNode;
  checked: boolean;
  disabled?: boolean;
  /** Saves the new value; the page's data then shows it. */
  save: (on: boolean) => Promise<unknown>;
  /** A dependent row whose parent is off. */
  dim?: boolean;
}) {
  const id = useId();
  const { run, pending, note } = useInstantSave(typeof label === "string" ? label : undefined);
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-4 text-sm">
        <span id={`${id}-label`} className={dim ? "font-medium text-muted-foreground" : "font-medium"}>{label}</span>
        <span className="flex shrink-0 items-center gap-2">
          {note}
          <Switch aria-labelledby={`${id}-label`} aria-describedby={help ? `${id}-help` : undefined} checked={checked}
                  // F373-2 (FC2-5): aria-disabled while it saves, so focus stays on the switch; a press then does nothing
                  disabled={disabled} aria-disabled={pending || undefined}
                  onCheckedChange={(on) => { if (!pending) run(() => save(on)); }} />
        </span>
      </div>
      {help && <p id={`${id}-help`} className="text-sm text-muted-foreground">{help}</p>}
    </div>
  );
}
