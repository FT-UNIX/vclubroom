import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api } from "@/shared/api/client";
import { ApiError, failureLine, passwordPausedMinutes } from "@/shared/api/errors";
import { answerConfirm, confirmAsked, subscribeConfirm } from "@/shared/lib/confirmIdentity";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/shared/ui/dialog";
import { Field, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { Skeleton } from "@/shared/ui/skeleton";
import { backFrom42, forget42, keepForResume } from "./confirmResume";
import { rememberReturnTo } from "./returnTo";
import { useSignInMethods } from "./SignInMethodsCard";
import { useTwoFactorStatus } from "./twoFactor";
import { useMe } from "./useMe";
import { Link } from "@/shared/navigation";

type Step = "password" | "code" | "fortyTwo";

/**
 * "Confirm it's you" (SD-2b, #1188), opened by `confirmed()` when a sensitive action answers SIGN_IN_AGAIN. Mounted
 * once by the shell. Each account is asked the same things every time:
 * - a password, no two-factor: the password;
 * - a password and two-factor: the password, then the code, in this dialog, sent together (#396: neither alone);
 * - 42 only: the 42 view at once; with two-factor, back from 42, the code.
 * Its own words throughout: never the server's PASSWORD_WRONG or PROOF_REQUIRED text (F369-8). Cancel is silent.
 */
export function ConfirmIdentityDialog() {
  const ask = useSyncExternalStore(subscribeConfirm, confirmAsked, () => null);
  const open = !!ask;
  const { data: me } = useMe();
  const methods = useSignInMethods(open);
  const twoFactor = useTwoFactorStatus(open);
  const hasPassword = methods.data?.passwordSet ?? me?.provider === "LOCAL";
  const codeOn = !!twoFactor.data?.enabled;
  const ready = !methods.isPending && !twoFactor.isPending;

  const [step, setStep] = useState<Step | null>(null);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  /** PASSWORD_PAUSED: minutes to wait, said under the password with a link to reset it (never a toast) */
  const [paused, setPaused] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const passwordField = useRef<HTMLInputElement>(null);

  // Where it starts, once what the account has is known
  const first: Step = hasPassword ? "password" : codeOn && me?.id && backFrom42(me.id) ? "code" : "fortyTwo";
  const current = step ?? (ready ? first : null);

  useEffect(() => {
    if (!open) { setStep(null); setPassword(""); setCode(""); setError(null); setPaused(null); setBusy(false); }
  }, [open]);

  function close(ok: boolean) {
    if (ok && me?.id) forget42(me.id);
    answerConfirm(ok);
  }

  async function send() {
    setBusy(true);
    setError(null);
    setPaused(null);
    try {
      const body = hasPassword ? (codeOn ? { password, code: code.trim() } : { password }) : { code: code.trim() };
      await api.POST("/api/me/confirm-identity", { body });
      close(true);
    } catch (caught) {
      setBusy(false);
      const why = caught instanceof ApiError ? caught.code : undefined;
      const wait = passwordPausedMinutes(caught);
      if (wait !== null) {
        setStep("password");
        setPaused(wait);
      } else if (why === "PASSWORD_WRONG") {
        // the text stays, selected, so it can be retyped or fixed (SD-2b)
        setStep("password");
        setError("That's not your password.");
        setTimeout(() => passwordField.current?.select(), 0);
      } else if (why === "CODE_WRONG") {
        setCode("");
        setError("That code didn't work. Try again.");
      } else if (why === "PROOF_REQUIRED") {
        // the account changed since this opened (a password removed, two-factor turned on): ask what's missing
        if (!hasPassword) setStep("fortyTwo");
        else setStep("code");
      } else {
        setError(failureLine(caught, "confirm it's you"));
      }
    }
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (current === "password") {
      if (!password) { setError("Enter your password."); return; }
      if (codeOn) { setError(null); setStep("code"); return; }       // the code next, then both go together
    } else if (!code.trim()) {
      setError("Enter the code.");
      return;
    }
    void send();
  }

  function logInWith42() {
    if (me?.id) keepForResume(me.id, ask?.resume);
    rememberReturnTo(window.location.pathname + window.location.search + window.location.hash);
    window.location.assign("/oauth2/authorization/fortytwo");
  }

  const description = current === "fortyTwo"
    ? "Log in with 42 again to confirm it's you. You'll come back to this page with what you typed."
    : current === "code" && !hasPassword
      ? "Enter a two-factor or recovery code to finish confirming it's you."
      : "This is a sensitive change. Enter your password.";

  return (
    <Dialog open={open} onOpenChange={(isOpen) => { if (!isOpen) close(false); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Confirm it's you</DialogTitle>
          <DialogDescription>{current ? description : "Checking how you log in…"}</DialogDescription>
        </DialogHeader>
        {current === null ? <Skeleton className="h-24" /> : current === "fortyTwo" ? (
          <DialogFooter>
            <Button variant="ghost" onClick={() => close(false)}>Cancel</Button>
            <Button onClick={logInWith42}>Log in with 42</Button>
          </DialogFooter>
        ) : (
          <form onSubmit={submit} className="space-y-4" noValidate>
            {hasPassword && (
              <Field>
                <FieldLabel htmlFor="confirm-password">Password</FieldLabel>
                <Input id="confirm-password" ref={passwordField} type="password" autoComplete="current-password"
                       autoFocus={current === "password"} readOnly={current === "code"}
                       aria-invalid={current === "password" && !!error} value={password}
                       onChange={(e) => setPassword(e.target.value)} />
              </Field>
            )}
            {current === "code" && (
              <Field>
                <FieldLabel htmlFor="confirm-code">Two-factor or recovery code</FieldLabel>
                <Input id="confirm-code" autoFocus autoComplete="one-time-code" inputMode="numeric"
                       aria-invalid={!!error} value={code} onChange={(e) => setCode(e.target.value)} />
              </Field>
            )}
            {error && <p role="alert" className="text-sm text-destructive-ink">{error}</p>}
            {paused !== null && (
              <p role="alert" className="text-sm text-destructive-ink">
                Too many tries. Wait {paused === 1 ? "1 minute" : `${paused} minutes`} and try again, or{" "}
                <Link to="/forgot-password" className="underline underline-offset-4">reset your password</Link>.
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => close(false)}>Cancel</Button>
              <Button type="submit" aria-disabled={busy || undefined}>
                {busy ? "Checking…" : current === "password" && codeOn ? "Continue" : "Confirm"}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
