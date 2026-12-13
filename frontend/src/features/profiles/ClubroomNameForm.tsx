import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { Field, FieldError, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { formatDate } from "@/shared/lib/dates";
import { Switch } from "@/shared/ui/switch";
import { useChangeName, useMyName, useShowFortyTwoLogin } from "./api";
import { ApiError, describeError, fieldErrorsOf } from "@/shared/api/errors";

/** Settings › Profile (U-15): my Clubroom name, and whether my 42 login shows while admins hide them. Copy: design lead. */
export function ClubroomNameForm() {
  const { data: mine } = useMyName();
  const change = useChangeName();
  const show = useShowFortyTwoLogin();
  const [handle, setHandle] = useState("");
  // WA-1 (#1060): what the server says about the name shows on the field; anything else above the button. No toast.
  const [problem, setProblem] = useState<{ onField: boolean; text: string } | null>(null);
  useEffect(() => setHandle(mine?.handle ?? ""), [mine?.handle]);
  if (!mine) return null;
  const coolingDown = !!mine.changeableFrom;
  const next = handle.trim().toLowerCase();

  return (
    <div className="max-w-lg space-y-6">
      <form className="space-y-3" onSubmit={(event) => {
        event.preventDefault();
        setProblem(null);
        change.mutate(next, {
          onSuccess: (saved) => toast.success(`Your Clubroom name is now @${saved.handle}. Old links to your profile stop working.`),
          onError: (error) => {
            const onField = fieldErrorsOf(error).handle ?? (error instanceof ApiError && error.code?.startsWith("HANDLE_") ? error.message : undefined);
            setProblem(onField ? { onField: true, text: onField } : { onField: false, text: describeError(error) });
          },
        });
      }}>
        <Field data-invalid={!!problem?.onField}>
          <FieldLabel htmlFor="clubroom-name">Clubroom name</FieldLabel>
          <Input id="clubroom-name" maxLength={30} autoComplete="off" disabled={coolingDown}
                 aria-describedby={problem?.onField ? "clubroom-name-hint clubroom-name-error" : "clubroom-name-hint"}
                 aria-invalid={!!problem?.onField}
                 value={handle} onChange={(event) => { setHandle(event.target.value.toLowerCase()); setProblem(null); }} />
          <p id="clubroom-name-hint" className="text-xs text-muted-foreground">
            {coolingDown
              ? `You can change it again on ${formatDate(mine.changeableFrom!)}.`
              : `Your profile address: /u/${next || mine.handle}. Lowercase letters, numbers, dots and underscores.`}
          </p>
          {problem?.onField && <FieldError id="clubroom-name-error" errors={[{ message: problem.text }]} />}
        </Field>
        {problem && !problem.onField && <p role="alert" className="text-sm text-destructive">{problem.text}</p>}
        <Button type="submit" disabled={coolingDown || !next || next === mine.handle || change.isPending}>Save</Button>
      </form>

      {mine.fortyTwoLogin && (
        <div className="space-y-1">
          {/* While locked, the switch shows what profiles actually show, not the stored choice. */}
          <label className="flex items-center justify-between gap-4 text-sm font-medium">
            <Switch checked={mine.lockedBy === "PLATFORM" ? true : mine.lockedBy === "ADMIN" ? false : !!mine.showFortyTwoLogin} disabled={!!mine.lockedBy || show.isPending}
                    aria-describedby="show-ft-login-hint"
                    onCheckedChange={(on) => show.mutate(on, { onError: (error) => toast.error(describeError(error)) })} className="order-last" />
            Show my 42 login on my profile
          </label>
          <p id="show-ft-login-hint" className="text-xs text-muted-foreground">
            {mine.lockedBy === "PLATFORM" ? "Admins show 42 logins for everyone."
              : mine.lockedBy === "ADMIN" ? "An admin hid your 42 login."
              : `${mine.fortyTwoLogin}. People can look you up on the intra with it.`}
          </p>
        </div>
      )}
    </div>
  );
}
