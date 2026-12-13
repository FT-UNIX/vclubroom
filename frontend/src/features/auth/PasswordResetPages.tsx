import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useSearchParams } from "@/shared/navigation";
import { api } from "@/shared/api/client";
import { ApiError, failureText } from "@/shared/api/errors";
import { FieldMessage, FILL_IN, PASSWORDS_DIFFER, atLeast, invalidProps, useFormCheck } from "@/shared/ui/formCheck";
import { Button, buttonVariants } from "@/shared/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";
import { Field, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";

const MIN = 10;
/** The backend's own words for an unknown, used or expired link (PasswordResetService). */
const LINK_SPENT = "This link has expired or was already used.";

function Frame({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return (
    <div className="mx-auto max-w-sm py-10">
      <Card>
        <CardHeader>
          <CardTitle className="text-xl">{title}</CardTitle>
          <CardDescription>{description}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">{children}</CardContent>
      </Card>
    </div>
  );
}

/** /forgot-password (E37-S03): asks for a link by email; the answer is the same whatever the account. */
export function ForgotPasswordPage() {
  const [value, setValue] = useState("");
  const ask = useMutation({ mutationFn: async () => { await api.POST("/api/public/password-reset", { body: { loginOrEmail: value.trim() } }); } });
  const form = useFormCheck(() => ({ who: value.trim() ? undefined : FILL_IN }));        // PT-30 (IV6-1)
  const busy = ask.isPending;
  if (ask.isSuccess) {
    return (
      <Frame title="Check your email" description="If an account with a password matches, we've sent it a link. It works once, for 30 minutes.">
        <p className="text-sm text-muted-foreground">Nothing after a few minutes? Check your spam folder, or ask again in two minutes.</p>
        <Link to="/login" className="text-link text-sm underline underline-offset-4">Back to log in</Link>
      </Frame>
    );
  }
  return (
    <Frame title="Forgot your password?" description="Enter your Clubroom name or your email, and we'll email you a link to set a new password.">
      <form ref={form.ref} noValidate className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (!busy && form.submit()) ask.mutate(); }}>
        <Field>
          <FieldLabel htmlFor="reset-who">Name or email</FieldLabel>
          <Input id="reset-who" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={value} onChange={(e) => setValue(e.target.value)}
                 {...invalidProps("reset-who", form.errors.who)} />
          <FieldMessage id="reset-who" error={form.errors.who} />
        </Field>
        {ask.isError && <p role="alert" className="text-sm text-destructive">{failureText(ask.error, { action: "send the link" }).text}</p>}
        <Button type="submit" className="w-full" aria-disabled={busy || undefined}>{busy ? "Sending…" : "Send me a link"}</Button>
      </form>
      <p className="text-sm text-muted-foreground">
        You log in with 42 only? Then there's no password to reset. <Link to="/cant-log-in" className="text-link underline underline-offset-4">Can't log in?</Link>
      </p>
    </Frame>
  );
}

/** /reset-password?token=… (E37-S03): the link from the email sets a new password, once. */
export function ResetPasswordPage() {
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const reset = useMutation({
    mutationFn: async () => { await api.POST("/api/public/password-reset/confirm", { body: { token, newPassword: next } }); },
  });
  // PT-30 (IV6-1, IV6-2): Set password stays enabled; the length is the frame's hint, and the field's error after a press
  const form = useFormCheck(() => ({
    next: next.length < MIN ? atLeast(MIN) : undefined,
    again: again !== next ? PASSWORDS_DIFFER : undefined,
  }));
  if (reset.isSuccess) {
    return (
      <Frame title="Your password is set" description="You've been logged out everywhere else. Log in with your new password.">
        <Link to="/login" className={buttonVariants({ className: "w-full" })}>Log in</Link>
      </Frame>
    );
  }
  // A link without its token can't work either: said the same way, with the way to a new one
  const invalid = !token || (reset.error instanceof ApiError && reset.error.code === "RESET_LINK_INVALID");
  const busy = reset.isPending;
  return (
    <Frame title="Set a new password" description={`At least ${MIN} characters.`}>
      <form ref={form.ref} noValidate className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (!busy && !invalid && form.submit()) reset.mutate(); }}>
        <Field>
          <FieldLabel htmlFor="reset-new">New password</FieldLabel>
          <Input id="reset-new" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)}
                 {...invalidProps("reset-new", form.errors.next)} />
          <FieldMessage id="reset-new" error={form.errors.next} />
        </Field>
        <Field>
          <FieldLabel htmlFor="reset-again">New password again</FieldLabel>
          <Input id="reset-again" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)}
                 {...invalidProps("reset-again", form.errors.again)} />
          <FieldMessage id="reset-again" error={form.errors.again} />
        </Field>
        {(invalid || reset.isError) && (
          <p role="alert" className="text-sm text-destructive">
            {invalid ? LINK_SPENT : failureText(reset.error, { action: "set your password" }).text}{" "}
            {invalid && <Link to="/forgot-password" className="text-link underline underline-offset-4">Ask for a new link</Link>}
          </p>
        )}
        <Button type="submit" className="w-full" aria-disabled={busy || invalid || undefined}>{busy ? "Setting…" : "Set password"}</Button>
      </form>
    </Frame>
  );
}
