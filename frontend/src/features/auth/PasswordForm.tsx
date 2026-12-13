import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { Button } from "@/shared/ui/button";
import { Field, FieldLabel } from "@/shared/ui/field";
import { FieldMessage, FILL_IN, focusFirstInvalid, PASSWORDS_DIFFER, atLeast, invalidProps, useFormCheck } from "@/shared/ui/formCheck";
import { Input } from "@/shared/ui/input";
import { toastError } from "@/shared/ui/toastError";

const MIN = 10;

/**
 * Change my password (local accounts, E15-S02): the current one, then the new one twice. This browser stays logged
 * in; the others are logged out.
 */
export function PasswordForm() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [wrong, setWrong] = useState(false);            // the server said it isn't my current password
  const change = useMutation({
    mutationFn: async () => {
      await api.PUT("/api/me/password", { body: { currentPassword: current, newPassword: next } });
    },
  });
  // PT-30 (IV6-1, IV6-2): Change password stays enabled; a press says what's wrong at the field and focuses it
  const form = useFormCheck(() => ({
    current: !current ? FILL_IN : wrong ? "That's not your current password." : undefined,
    next: next.length < MIN ? atLeast(MIN) : undefined,
    again: again !== next ? PASSWORDS_DIFFER : undefined,
  }));
  const busy = change.isPending;

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !form.submit()) return;
    change.mutate(undefined, {
      onSuccess: () => {
        toast.success("Password changed. Your other browsers are logged out.");
        setCurrent("");
        setNext("");
        setAgain("");
        form.reset();
      },
      onError: (error) => {
        // PT-30: the server's field answer goes under the field it's about
        if (error instanceof ApiError && error.code === "WRONG_PASSWORD") { setWrong(true); focusFirstInvalid(form.ref.current); }
        else toastError(error, "change your password");
      },
    });
  }

  return (
    <form ref={form.ref} onSubmit={onSubmit} noValidate className="max-w-sm space-y-3">
      <Field>
        <FieldLabel htmlFor="current-password">Current password</FieldLabel>
        <Input id="current-password" type="password" autoComplete="current-password" value={current} onChange={(e) => { setCurrent(e.target.value); setWrong(false); }}
               {...invalidProps("current-password", form.errors.current)} />
        <FieldMessage id="current-password" error={form.errors.current} />
      </Field>
      <Field>
        <FieldLabel htmlFor="new-password">New password</FieldLabel>
        <Input id="new-password" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)}
               {...invalidProps("new-password", form.errors.next, true)} />
        <FieldMessage id="new-password" error={form.errors.next} hint={`At least ${MIN} characters.`} />
      </Field>
      <Field>
        <FieldLabel htmlFor="new-password-again">New password, again</FieldLabel>
        <Input id="new-password-again" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)}
               {...invalidProps("new-password-again", form.errors.again)} />
        <FieldMessage id="new-password-again" error={form.errors.again} />
      </Field>
      <Button type="submit" aria-disabled={busy || undefined}>{busy ? "Changing…" : "Change password"}</Button>
    </form>
  );
}
