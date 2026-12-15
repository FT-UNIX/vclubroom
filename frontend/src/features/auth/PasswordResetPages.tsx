import { useMutation } from "@tanstack/react-query";
import { usePageTitle } from "@/shared/lib/usePageTitle";
import { PAGE_TITLES } from "@/shared/lib/pageTitles";
import { useRef, useState } from "react";
import { Link, useSearchParams } from "@/shared/navigation";
import { api } from "@/shared/api/client";
import { ApiError, failureLine } from "@/shared/api/errors";
import { Button, buttonVariants } from "@/shared/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";
import { Field, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { FieldError, MIN_PASSWORD, useNewPassword } from "./newPassword";

/** #1452 LG-1 (#958): one wording for a reset link that has run out, was used, or arrived without its token. */
function DeadLink() {
  return (
    <Frame title="This link doesn't work." description="Ask for a new one. Links work once, for 30 minutes.">
      <Link to="/forgot-password" className={buttonVariants({ className: "w-full" })}>Ask for a new link</Link>
    </Frame>
  );
}

function Frame({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return (
    <div className="mx-auto max-w-sm py-10">
      <Card>
        <CardHeader>
          <CardTitle className="text-xl"><h1>{title}</h1></CardTitle>   {/* A2-38: a real heading */}
          <CardDescription>{description}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">{children}</CardContent>
      </Card>
    </div>
  );
}

/** /forgot-password (E37-S03): asks for a link by email; the answer is the same whatever the account. */
export function ForgotPasswordPage() {
  usePageTitle(PAGE_TITLES.forgotPassword);                              // PW-1 (#1613): the same title in both apps
  const [query] = useSearchParams();
  const [value, setValue] = useState(() => query.get("who") ?? "");        // CL-1 (#1666): from Can't log in
  const [empty, setEmpty] = useState(false);              // pressed with nothing typed
  const who = useRef<HTMLInputElement>(null);
  const ask = useMutation({ mutationFn: async () => { await api.POST("/api/public/password-reset", { body: { loginOrEmail: value.trim() } }); } });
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
      <form className="space-y-3" onSubmit={(e) => {
        e.preventDefault();
        // #479's rule: Send me a link stays enabled; with nothing typed it says so at the field
        if (!value.trim()) { setEmpty(true); who.current?.focus(); return; }
        ask.mutate();
      }}>
        <Field>
          <FieldLabel htmlFor="reset-who">Name or email</FieldLabel>
          <Input ref={who} id="reset-who" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={value}
                 aria-invalid={empty || undefined} aria-describedby={empty ? "reset-who-error" : undefined}
                 onChange={(e) => { setValue(e.target.value); setEmpty(false); }} />
          {empty && <FieldError id="reset-who-error">Enter your Clubroom name or email.</FieldError>}
        </Field>
        {ask.isError && <p role="alert" className="text-sm text-destructive-ink">{failureLine(ask.error, "send the link")}</p>}
        <Button type="submit" className="w-full" busy={ask.isPending}>Send me a link</Button>
      </form>
      <p className="text-sm text-muted-foreground">
        You log in with 42 only? Then there's no password to reset. <Link to="/cant-log-in" className="text-link underline underline-offset-4">Can't log in?</Link>
      </p>
    </Frame>
  );
}

/** /reset-password?token=… (E37-S03): the link from the email sets a new password, once. */
export function ResetPasswordPage() {
  usePageTitle(PAGE_TITLES.setPassword);                              // PW-1 (#1613): the same title in both apps
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const pw = useNewPassword({ next: "reset-new", again: "reset-again" });
  const reset = useMutation({
    mutationFn: async () => { await api.POST("/api/public/password-reset/confirm", { body: { token, newPassword: pw.next } }); },
  });
  if (reset.isSuccess) {
    return (
      <Frame title="Your password is set" description="You've been logged out everywhere else. Log in with your new password.">
        <Link to="/login" className={buttonVariants({ className: "w-full" })}>Log in</Link>
      </Frame>
    );
  }
  // LR-1: our words, never the server's; a used, expired or cut-short link leads to a new one
  if (!token || (reset.error instanceof ApiError && reset.error.code === "RESET_LINK_INVALID")) return <DeadLink />;
  const failure = reset.isError ? failureLine(reset.error, "set the password") : "";
  return (
    <Frame title="Set a new password" description={`Use at least ${MIN_PASSWORD} characters.`}>
      <form className="space-y-3" onSubmit={(e) => {
        e.preventDefault();
        if (!pw.check()) return;
        reset.mutate();
      }}>
        <Field>
          <FieldLabel htmlFor="reset-new">New password</FieldLabel>
          <Input {...pw.nextInput} />
          {pw.nextError}
        </Field>
        <Field>
          <FieldLabel htmlFor="reset-again">New password, again</FieldLabel>
          <Input {...pw.againInput} />
          {pw.againError}
        </Field>
        {failure && (
          <p role="alert" className="text-sm text-destructive-ink">
            {failure}
          </p>
        )}
        <Button type="submit" className="w-full" busy={reset.isPending}>Set password</Button>
      </form>
    </Frame>
  );
}
