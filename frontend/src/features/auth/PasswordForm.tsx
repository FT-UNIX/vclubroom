import { useMutation } from "@tanstack/react-query";
import { FILL_IN, MISMATCH } from "./newPassword";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/shared/api/client";
import { errorsOnFields } from "@/shared/api/errors";
import { Button } from "@/shared/ui/button";
import { Field, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { toastError } from "@/shared/ui/toastError";
import { aboutThePassword, PasswordLine } from "./PasswordPaused";

const MIN = 10;

/**
 * Change my password (local accounts, E15-S02): the current one, then the new one twice. This browser stays logged
 * in; the others are logged out.
 */
export function PasswordForm() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const change = useMutation({
    mutationFn: async () => {
      await api.PUT("/api/me/password", { body: { currentPassword: current, newPassword: next } });
    },
  });
  const [tried, setTried] = useState(false);                       // F369-13: Save was pressed with the two different
  const mismatch = (tried || again.length > 0) && again !== next;
  const [empty, setEmpty] = useState(false);                       // #404: an empty submit is stopped here, never sent
  const shown = empty || aboutThePassword(change.error);
  // #1146 (FC2-4): a failure that names a field shows under it, focused; anything else is a toast. The current
  // password's own line (empty, wrong or paused) is PasswordLine's (#404, #1331).
  const [newPasswordError, setNewPasswordError] = useState<string | undefined>();
  const currentRef = useRef<HTMLInputElement>(null);
  const nextRef = useRef<HTMLInputElement>(null);
  const againRef = useRef<HTMLInputElement>(null);

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (change.isPending) return;
    setNewPasswordError(undefined);
    if (!current) { setEmpty(true); currentRef.current?.focus(); return; }
    // F369-13 (#479's rule): the button stays enabled; what's wrong is said at the field, which gets focus
    if (next.length < MIN) { setNewPasswordError(`Use at least ${MIN} characters.`); nextRef.current?.focus(); return; }
    if (next !== again) { setTried(true); againRef.current?.focus(); return; }
    change.mutate(undefined, {
      onSuccess: () => {
        toast.success("Password changed. Your other browsers are logged out.");
        setCurrent("");
        setNext("");
        setAgain("");
      },
      onError: (error) => {
        if (aboutThePassword(error)) { currentRef.current?.focus(); return; }
        const found = errorsOnFields(error, "change your password", { PASSWORD_TOO_LONG: "newPassword" });
        if (found.newPassword) { setNewPasswordError(found.newPassword); nextRef.current?.focus(); }
        else toastError(error, "change your password");
      },
    });
  }

  return (
    <form onSubmit={onSubmit} className="max-w-sm space-y-3">
      <Field data-invalid={shown}>
        <FieldLabel htmlFor="current-password">Current password</FieldLabel>
        <Input ref={currentRef} id="current-password" type="password" autoComplete="current-password" value={current}
               aria-invalid={shown || undefined} aria-describedby={shown ? "current-password-error" : undefined}
               onChange={(e) => { setCurrent(e.target.value); setEmpty(false); }} />
        <PasswordLine id="current-password-error" empty={empty} error={change.error} current />
      </Field>
      <Field data-invalid={!!newPasswordError}>
        <FieldLabel htmlFor="new-password">New password</FieldLabel>
        <Input ref={nextRef} id="new-password" type="password" autoComplete="new-password" value={next}
               aria-invalid={!!newPasswordError || undefined}
               aria-describedby={newPasswordError ? "new-password-error" : "new-password-hint"}
               onChange={(e) => { setNext(e.target.value); setNewPasswordError(undefined); }} />
        {/* #1384: the rule and its error are the same words, so the error takes the hint's place, never beside it */}
        {newPasswordError ? <p id="new-password-error" className="text-xs font-medium text-destructive-ink">{newPasswordError}</p>
          : <p id="new-password-hint" className="text-xs text-muted-foreground">Use at least {MIN} characters.</p>}
      </Field>
      <Field>
        <FieldLabel htmlFor="new-password-again">New password, again</FieldLabel>
        <Input ref={againRef} id="new-password-again" type="password" autoComplete="new-password" value={again}
               aria-invalid={mismatch || undefined} aria-describedby={mismatch ? "new-password-again-error" : undefined}
               onChange={(e) => setAgain(e.target.value)} />
        {mismatch && <p id="new-password-again-error" className="text-xs font-medium text-destructive-ink">{again === "" ? FILL_IN : MISMATCH}</p>}
      </Field>
      <Button type="submit" busy={change.isPending}>Change password</Button>
    </form>
  );
}
