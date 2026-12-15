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
import { PasswordPaused } from "./PasswordPaused";
import { CodeField, codeReady, notReadyWords } from "./CodeField";

type Step = "password" | "code" | "fortyTwo";

/**
 * "Confirm it's you" (SD-2b, #1188), opened by `confirmed()` when a sensitive action answers SIGN_IN_AGAIN. Mounted
 * once by the shell. Each account is asked the same things every time:
 * - a password, no two-factor: the password;
 * - a password and two-factor: the password, then the code, in this dialog, sent together (#396: neither alone);
 * - 42 only: the 42 view at once; with two-factor, back from 42, the code.
 * Its own words throughout: never the server's PASSWORD_WRONG or PROOF_REQUIRED text (F369-8). Cancel is silent.
 */
/** #1146 (write-actions.md): a wrong password, at its field. */
const WRONG_PASSWORD = "That password isn't right.";
const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

export function ConfirmIdentityDialog() {
  const ask = useSyncExternalStore(subscribeConfirm, confirmAsked, () => null);
  const open = !!ask;
  const { data: me } = useMe();
  const methods = useSignInMethods(open);
  const twoFactor = useTwoFactorStatus(open);
  const hasPassword = methods.data?.passwordSet ?? me?.provider === "LOCAL";
  // #1188: in proof mode (withProof) the action says whether it needs a code; otherwise the account's two-factor does
  const codeOn = ask?.attempt ? !!ask.code : !!twoFactor.data?.enabled;
  const ready = !methods.isPending && !twoFactor.isPending;

  const [step, setStep] = useState<Step | null>(null);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  /** PASSWORD_PAUSED: minutes to wait, said under the password with a link to reset it (never a toast) */
  const [paused, setPaused] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [recovery, setRecovery] = useState(false);             // UXM-117: a recovery code has letters, so a text field
  const passwordField = useRef<HTMLInputElement>(null);

  // Where it starts, once what the account has is known
  const first: Step = hasPassword ? "password" : codeOn && me?.id && backFrom42(me.id) ? "code" : "fortyTwo";
  const current = step ?? (ready ? first : null);

  useEffect(() => {
    if (!open) { setStep(null); setPassword(""); setCode(""); setError(null); setPaused(null); setBusy(false); setRecovery(false); }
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
      if (ask?.attempt) {
        // proof mode: the action itself carries the proof
        await ask.attempt({ password: hasPassword ? password : undefined, code: codeOn ? code.trim() : undefined });
      } else {
        const body = hasPassword ? (codeOn ? { password, code: code.trim() } : { password }) : { code: code.trim() };
        await api.POST("/api/me/confirm-identity", { body });
      }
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
        setError(WRONG_PASSWORD);                         // #1146 (PT-30): said at the field, which keeps focus
        setTimeout(() => { passwordField.current?.focus(); passwordField.current?.select(); }, 0);   // design: focus at the field
      } else if (codeOn && (why === "CODE_WRONG" || why === "TWO_FACTOR_CODE_WRONG" || why === "TWO_FACTOR_RECOVERY_CODE_WRONG")) {
        setCode("");
        setError("That code didn't work. Try again.");
      } else if (why === "PROOF_REQUIRED") {
        // the account changed since this opened (a password removed, two-factor turned on): ask what's missing
        if (!hasPassword) setStep("fortyTwo");
        else setStep("code");
      } else if (ask?.fail) {
        ask.fail(caught);                                 // proof mode: not about the proof, so the action's caller says it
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
    } else if (!codeReady(code, recovery)) {
      setError(notReadyWords(recovery));                          // PW-C: says why, rather than a greyed-out button
      return;
    }
    void send();
  }

  function logInWith42() {
    if (me?.id) keepForResume(me.id, ask?.resume);
    const section = ask?.resume?.section;                        // SI-1: back at the form's part of the page
    rememberReturnTo(window.location.pathname + window.location.search + (section ? `#${section}` : window.location.hash));
    window.location.assign("/oauth2/authorization/fortytwo");
  }

  // SS-2: an action can say what it does first (its consequence); then what this step asks for
  const consequence = ask?.consequence;
  const asks = current === "fortyTwo"
    ? "Log in with 42 again to confirm it's you. You'll come back to this page with what you typed."
    : current === "code" && !hasPassword
      ? "Enter a two-factor or recovery code to finish confirming it's you."
      : consequence ? "Enter your password." : "This is a sensitive change. Enter your password.";
  const description = consequence ? `${consequence} ${asks}` : asks;

  return (
    <Dialog open={open} onOpenChange={(isOpen) => { if (!isOpen) close(false); }}>
      <DialogContent>
        <DialogHeader>
          {/* #1146: the title names what's being confirmed: the action's own question, or "Confirm it's you to …" */}
          <DialogTitle>{ask?.title ?? (ask?.resume?.action ? `Confirm it's you to ${lowerFirst(ask.resume.action)}` : "Confirm it's you")}</DialogTitle>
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
                       aria-invalid={current === "password" && error === WRONG_PASSWORD}
                       aria-describedby={current === "password" && error === WRONG_PASSWORD ? "confirm-password-wrong" : undefined} value={password}
                       onChange={(e) => { setPassword(e.target.value); if (error === WRONG_PASSWORD) setError(null); }} />
                {current === "password" && error === WRONG_PASSWORD && (
                  <p id="confirm-password-wrong" className="text-xs font-medium text-destructive-ink">{WRONG_PASSWORD}</p>
                )}
              </Field>
            )}
            {/* UXM-117: login's code field: the number keypad and one-time-code autofill, or a recovery code as text */}
            {current === "code" && (
              <CodeField id="confirm-code" label="Code" value={code} onChange={(next) => { setCode(next); setError(null); }}
                         recovery={recovery} onRecovery={(on) => { setRecovery(on); setCode(""); setError(null); }}
                         error={error} autoFocus />
            )}
            {current !== "code" && error && error !== WRONG_PASSWORD && <p role="alert" className="text-sm text-destructive-ink">{error}</p>}
            {paused !== null && <PasswordPaused minutes={paused} />}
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
