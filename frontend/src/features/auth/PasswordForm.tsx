import { useMutation } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/shared/api/client";
import { Button } from "@/shared/ui/button";
import { Field, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { errorsOnFields } from "@/shared/api/errors";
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
  const change = useMutation({
    mutationFn: async () => {
      await api.PUT("/api/me/password", { body: { currentPassword: current, newPassword: next } });
    },
  });
  const mismatch = again.length > 0 && again !== next;
  // #1146 (FC2-4): a failure that names a field shows under it, focused; anything else is a toast
  const [onField, setOnField] = useState<{ currentPassword?: string; newPassword?: string }>({});
  const currentRef = useRef<HTMLInputElement>(null);
  const nextRef = useRef<HTMLInputElement>(null);

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setOnField({});
    change.mutate(undefined, {
      onSuccess: () => {
        toast.success("Password changed. Your other browsers are logged out.");
        setCurrent("");
        setNext("");
        setAgain("");
      },
      onError: (error) => {
        const found = errorsOnFields(error, "change your password", { WRONG_PASSWORD: "currentPassword", PASSWORD_TOO_LONG: "newPassword" });
        setOnField(found);
        if (found.currentPassword) currentRef.current?.focus();
        else if (found.newPassword) nextRef.current?.focus();
        else toastError(error, "change your password");
      },
    });
  }

  return (
    <form onSubmit={onSubmit} className="max-w-sm space-y-3">
      <Field data-invalid={!!onField.currentPassword}>
        <FieldLabel htmlFor="current-password">Current password</FieldLabel>
        <Input ref={currentRef} id="current-password" type="password" autoComplete="current-password" value={current}
               aria-invalid={!!onField.currentPassword || undefined} aria-describedby={onField.currentPassword ? "current-password-error" : undefined}
               onChange={(e) => { setCurrent(e.target.value); setOnField((now) => ({ ...now, currentPassword: undefined })); }} />
        {onField.currentPassword && <p id="current-password-error" className="text-xs font-medium text-destructive-ink">{onField.currentPassword}</p>}
      </Field>
      <Field data-invalid={!!onField.newPassword}>
        <FieldLabel htmlFor="new-password">New password</FieldLabel>
        <Input ref={nextRef} id="new-password" type="password" autoComplete="new-password" value={next}
               aria-invalid={!!onField.newPassword || undefined}
               aria-describedby={onField.newPassword ? "new-password-hint new-password-error" : "new-password-hint"}
               onChange={(e) => { setNext(e.target.value); setOnField((now) => ({ ...now, newPassword: undefined })); }} />
        <p id="new-password-hint" className="text-xs text-muted-foreground">At least {MIN} characters.</p>
        {onField.newPassword && <p id="new-password-error" className="text-xs font-medium text-destructive-ink">{onField.newPassword}</p>}
      </Field>
      <Field>
        <FieldLabel htmlFor="new-password-again">New password, again</FieldLabel>
        <Input id="new-password-again" type="password" autoComplete="new-password" value={again} aria-invalid={mismatch}
               onChange={(e) => setAgain(e.target.value)} />
        {mismatch && <p className="text-xs text-destructive">The two don't match.</p>}
      </Field>
      <Button type="submit" disabled={!current || next.length < MIN || next !== again || change.isPending}>Change password</Button>
    </form>
  );
}
