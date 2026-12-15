import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { Field, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { formatDate } from "@/shared/lib/dates";
import { SettingSwitch } from "@/shared/ui/instantSave";
import { useChangeName, useMyName, useShowFortyTwoLogin } from "./api";
import { ApiError } from "@/shared/api/errors";

/** The field's rules, in the server's words (HANDLE_INVALID): shown under the field, never as a toast. */
const INVALID = "Use 3 to 30 lowercase letters, numbers, dots or underscores, starting and ending with a letter or number.";

/**
 * failure-copy.md FC2-3, the design lead's approved lines for the name's codes (until #1222's failureText); anything
 * else is the generic line. HANDLE_COOLDOWN's detail carries a raw instant, so the date is ours (PT-28).
 */
function nameFailure(error: Error): string {
  if (!(error instanceof ApiError)) return "Couldn't save. Try again.";
  switch (error.code) {
    case "HANDLE_TAKEN": return "That name is taken. Try another.";
    case "HANDLE_RESERVED": return "That name is reserved. Try another.";
    case "HANDLE_IS_A_42_LOGIN": return "That name belongs to a 42 student. Try another.";          // U-166 A
    case "HANDLE_COOLDOWN": {
      // the backend's copy branch (#1215) sends `until`; today's server has the instant only inside the detail
      const until = (error.problem as { until?: unknown } | null)?.until;
      const when = typeof until === "string" ? until : error.message.match(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/)?.[0];
      return when ? `You can change it again on ${formatDate(when)}.` : "You can't change it again yet.";
    }
    default: return "Couldn't save. Try again.";
  }
}

/** Settings › Profile (U-15): my Clubroom name, and whether my 42 login shows while admins hide them. Copy: design lead. */

export function ClubroomNameForm() {
  const { data: mine } = useMyName();
  const change = useChangeName();
  const show = useShowFortyTwoLogin();
  const [handle, setHandle] = useState("");
  const [invalid, setInvalid] = useState(false);
  useEffect(() => setHandle(mine?.handle ?? ""), [mine?.handle]);
  if (!mine) return null;
  const coolingDown = !!mine.changeableFrom;
  const next = handle.trim().toLowerCase();

  return (
    <div className="max-w-lg space-y-6">
      <form className="space-y-3" onSubmit={(event) => {
        event.preventDefault();
        if (change.isPending) return;                   // M-8: busy keeps focus, so Enter can still ask
        change.mutate(next, {
          onSuccess: () => toast.success("Clubroom name saved."),
          // SM-2: the field goes back to the saved name, so it never shows one that wasn't kept
          // HANDLE_INVALID keeps what was typed and says why under the field, so it can be fixed in place
          onError: (error) => {
            if (error instanceof ApiError && error.code === "HANDLE_INVALID") return setInvalid(true);
            setHandle(mine.handle ?? "");
            toast.error(nameFailure(error));
          },
        });
      }}>
        <Field>
          <FieldLabel htmlFor="clubroom-name">Clubroom name</FieldLabel>
          <Input id="clubroom-name" maxLength={30} autoComplete="off" disabled={coolingDown} aria-describedby={invalid ? "clubroom-name-error clubroom-name-hint" : "clubroom-name-hint"}
                 aria-invalid={invalid || undefined}
                 value={handle} onChange={(event) => { setHandle(event.target.value.toLowerCase()); setInvalid(false); }} />
          {invalid && <p id="clubroom-name-error" role="alert" className="text-xs font-medium text-destructive-ink">{INVALID}</p>}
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
