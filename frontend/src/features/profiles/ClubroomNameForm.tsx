import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { Field, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { formatDate } from "@/shared/lib/dates";
import { SettingSwitch } from "@/shared/ui/instantSave";
import { useChangeName, useMyName, useShowFortyTwoLogin } from "./api";

/** Settings › Profile (U-15): my Clubroom name, and whether my 42 login shows while admins hide them. Copy: design lead. */
export function ClubroomNameForm() {
  const { data: mine } = useMyName();
  const change = useChangeName();
  const show = useShowFortyTwoLogin();
  const [handle, setHandle] = useState("");
  useEffect(() => setHandle(mine?.handle ?? ""), [mine?.handle]);
  if (!mine) return null;
  const coolingDown = !!mine.changeableFrom;
  const next = handle.trim().toLowerCase();

  return (
    <div className="max-w-lg space-y-6">
      <form className="space-y-3" onSubmit={(event) => {
        event.preventDefault();
        change.mutate(next, {
          onSuccess: (saved) => toast.success(`Your Clubroom name is now @${saved.handle}. Old links to your profile stop working.`),
          onError: (error) => toast.error(error.message),
        });
      }}>
        <Field>
          <FieldLabel htmlFor="clubroom-name">Clubroom name</FieldLabel>
          <Input id="clubroom-name" maxLength={30} autoComplete="off" disabled={coolingDown} aria-describedby="clubroom-name-hint"
                 value={handle} onChange={(event) => setHandle(event.target.value.toLowerCase())} />
          <p id="clubroom-name-hint" className="text-xs text-muted-foreground">
            {coolingDown
              ? `You can change it again on ${formatDate(mine.changeableFrom!)}.`
              : `Your profile address: /u/${next || mine.handle}. Lowercase letters, numbers, dots and underscores.`}
          </p>
        </Field>
        <Button type="submit" disabled={coolingDown || !next || next === mine.handle || change.isPending}>Save</Button>
      </form>

      {mine.fortyTwoLogin && (
        // While locked, the switch shows what profiles actually show, not the stored choice.
        // errors: SettingSwitch says so, with Retry (SM-2)
        <SettingSwitch label="Show my 42 login on my profile" disabled={!!mine.lockedBy}
                       checked={mine.lockedBy === "PLATFORM" ? true : mine.lockedBy === "ADMIN" ? false : !!mine.showFortyTwoLogin}
                       save={(on) => /* errors: SettingSwitch, with Retry */ show.mutateAsync(on)}
                       help={mine.lockedBy === "PLATFORM" ? "Admins show 42 logins for everyone."
                         : mine.lockedBy === "ADMIN" ? "An admin hid your 42 login."
                         : `${mine.fortyTwoLogin}. People can look you up on the intra with it.`} />
      )}
    </div>
  );
}
