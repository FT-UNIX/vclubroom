import { useEffect, useState } from "react";
import { useUnsaved } from "@/shared/lib/unsaved";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { Field, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { formatDate } from "@/shared/lib/dates";
import { SettingSwitch } from "@/shared/ui/instantSave";
import { useChangeName, useMyName, useShowFortyTwoLogin } from "./api";
import { ApiError } from "@/shared/api/errors";

/** How long a new name holds before it can change again (the server's ClubroomNameService.COOLDOWN). */
const COOLDOWN_DAYS = 30;

/** The field's rules, in the server's words (HANDLE_INVALID): shown under the field, never as a toast. */
const INVALID = "Use 3 to 30 lowercase letters, numbers, dots or underscores, starting and ending with a letter or number.";

/**
 * failure-copy.md FC2-3, the design lead's approved lines for the name's codes (until #1222's failureText); anything
 * else is the generic line. HANDLE_COOLDOWN's detail carries a raw instant, so the date is ours (PT-28).
 */
function nameFailure(error: Error): string | null {
  if (!(error instanceof ApiError)) return null;
  switch (error.code) {
    case "HANDLE_INVALID": return INVALID;
    case "HANDLE_TAKEN": return "That name is taken. Try another.";
    case "HANDLE_RESERVED": return "That name is reserved. Try another.";
    case "HANDLE_IS_A_42_LOGIN": return "That name belongs to a 42 student. Try another.";          // U-166 A
    case "HANDLE_COOLDOWN": {
      // the backend's copy branch (#1215) sends `until`; today's server has the instant only inside the detail
      const until = (error.problem as { until?: unknown } | null)?.until;
      const when = typeof until === "string" ? until : error.message.match(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/)?.[0];
      return when ? `You can change it again on ${formatDate(when)}.` : "You can't change it again yet.";
    }
    default: return null;
  }
}

/** Settings › Profile (U-15): my Clubroom name, and whether my 42 login shows while admins hide them. Copy: design lead. */

export function ClubroomNameForm() {
  const { data: mine } = useMyName();
  const change = useChangeName();
  const show = useShowFortyTwoLogin();
  const [handle, setHandle] = useState("");
  // AC-4 (#1440): what the server refuses about the name is said under the field, with what was typed kept
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);             // AC-3 (PT-19): a name change confirms first
  useEffect(() => setHandle(mine?.handle ?? ""), [mine?.handle]);
  // IV17-3 (#1385): Settings › Profile asks before leaving with a new name typed and not saved
  useUnsaved("clubroom-name", !!mine?.handle && !!handle.trim() && handle.trim().toLowerCase() !== mine.handle);
  if (!mine) return null;
  const coolingDown = !!mine.changeableFrom;
  const next = handle.trim().toLowerCase();

  return (
    <div className="max-w-lg space-y-6">
      <form className="space-y-3" onSubmit={(event) => {
        event.preventDefault();
        if (change.isPending || coolingDown || !next || next === mine.handle) return;   // M-8: busy keeps focus, so Enter can still ask
        setAsking(true);
      }}>
        <Field>
          <FieldLabel htmlFor="clubroom-name">Clubroom name</FieldLabel>
          <Input id="clubroom-name" maxLength={30} autoComplete="off" disabled={coolingDown} aria-describedby={fieldError ? "clubroom-name-error clubroom-name-hint" : "clubroom-name-hint"}
                 aria-invalid={!!fieldError || undefined}
                 value={handle} onChange={(event) => { setHandle(event.target.value.toLowerCase()); setFieldError(null); }} />
          {fieldError && <p id="clubroom-name-error" role="alert" className="text-xs font-medium text-destructive-ink">{fieldError}</p>}
          <p id="clubroom-name-hint" className="text-xs text-muted-foreground">
            {coolingDown
              ? `You can change it again on ${formatDate(mine.changeableFrom!)}.`
              : next && next !== mine.handle
                ? `Your profile address becomes /u/${next}. Old links to your profile stop working.`
                : `Your profile address: /u/${mine.handle}. Lowercase letters, numbers, dots and underscores.`}
          </p>
        </Field>
        <Button type="submit" disabled={coolingDown || !next || next === mine.handle} busy={change.isPending}>Save</Button>
      </form>
      <ConfirmDialog open={asking} onClose={() => setAsking(false)} tone="default" action="change your Clubroom name"
                     title={`Change your Clubroom name to @${next}?`}
                     description={`Links to /u/${mine.handle} stop working. You can't change it again until ${formatDate(new Date(Date.now() + COOLDOWN_DAYS * 86_400_000))}.`}
                     confirmLabel="Change name" busyLabel="Changing…" cancelLabel={`Keep @${mine.handle}`}
                     // a refusal about the name closes the dialog and is said at the field; anything else stays in it
                     onConfirm={() => change.mutateAsync(next).then(() => { toast.success(`Your Clubroom name is now @${next}.`); }, (error: Error) => {
                       const line = nameFailure(error);
                       if (!line) throw error;
                       setFieldError(line);
                       setAsking(false);
                       requestAnimationFrame(() => document.getElementById("clubroom-name")?.focus());
                     })} />

      {mine.fortyTwoLogin && (
        // While locked, the switch shows what profiles actually show, not the stored choice.
        // errors: SettingSwitch says so, with Retry (SM-2)
        <SettingSwitch label="Show my 42 login on my profile" disabled={!!mine.lockedBy}
                       checked={mine.lockedBy === "PLATFORM" ? true : mine.lockedBy === "ADMIN" ? false : !!mine.showFortyTwoLogin}
                       save={(on) => /* errors: SettingSwitch, with Retry */ show.mutateAsync(on)}
                       help={mine.lockedBy === "PLATFORM" ? "An admin set 42 logins to show for everyone."
                         : mine.lockedBy === "ADMIN" ? "An admin hid your 42 login."
                         : `${mine.fortyTwoLogin}. People can look you up on the intra with it.`} />
      )}
    </div>
  );
}
