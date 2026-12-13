import { useState, useSyncExternalStore } from "react";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { answerConfirm, confirmAsked, subscribeConfirm } from "@/shared/lib/confirmIdentity";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/shared/ui/dialog";
import { Field, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { rememberReturnTo } from "./returnTo";

/**
 * "Confirm it's you" (SD-2, #1188), opened by `confirmed()` when a sensitive action answers SIGN_IN_AGAIN: the password,
 * or a two-factor code (an app code or a recovery code). A 42-only account without two-factor logs in with 42 again
 * (PROOF_REQUIRED), and comes back to this page to do it once more. Mounted once by the shell.
 */
export function ConfirmIdentityDialog() {
  const ask = useSyncExternalStore(subscribeConfirm, confirmAsked, () => null);
  const [withCode, setWithCode] = useState(false);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [needs42, setNeeds42] = useState(false);
  const [busy, setBusy] = useState(false);

  function close(ok: boolean) {
    setValue(""); setError(null); setWithCode(false); setNeeds42(false); setBusy(false);
    answerConfirm(ok);
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !value.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api.POST("/api/me/confirm-identity", { body: withCode ? { code: value.trim() } : { password: value } });
      close(true);
    } catch (caught) {
      setBusy(false);
      setValue("");
      if (caught instanceof ApiError && caught.code === "PROOF_REQUIRED") { setNeeds42(true); return; }
      // WQ-9: never the server's words (failure-copy.md WRONG_PASSWORD; a code as on SecondFactorPage)
      setError(withCode ? "That code didn't work. Try again." : "That's not your password.");
    }
  }

  function loginWith42() {
    rememberReturnTo(window.location.pathname + window.location.search);
    window.location.assign("/oauth2/authorization/fortytwo");
  }

  return (
    <Dialog open={!!ask} onOpenChange={(open) => { if (!open) close(false); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Confirm it's you</DialogTitle>
          <DialogDescription>
            {needs42 ? "Log in with 42 again to confirm it's you. You'll come back here to finish." : "This is a sensitive change. Enter your password or a two-factor code."}
          </DialogDescription>
        </DialogHeader>
        {needs42 ? (
          <DialogFooter>
            <Button variant="ghost" onClick={() => close(false)}>Cancel</Button>
            <Button onClick={loginWith42}>Log in with 42</Button>
          </DialogFooter>
        ) : (
          <form onSubmit={submit} className="space-y-4" noValidate>
            <Field>
              <FieldLabel htmlFor="confirm-identity">{withCode ? "Two-factor or recovery code" : "Password"}</FieldLabel>
              <Input id="confirm-identity" key={withCode ? "code" : "password"} autoFocus
                     type={withCode ? "text" : "password"} autoComplete={withCode ? "one-time-code" : "current-password"}
                     inputMode={withCode ? "numeric" : undefined} aria-invalid={!!error} value={value}
                     onChange={(e) => setValue(e.target.value)} />
            </Field>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button type="button" variant="link" className="h-auto px-0" onClick={() => { setWithCode(!withCode); setValue(""); setError(null); }}>
                {withCode ? "Use my password" : "Use a two-factor code"}
              </Button>
              <div className="flex gap-2">
                <Button type="button" variant="ghost" onClick={() => close(false)}>Cancel</Button>
                <Button type="submit" aria-disabled={busy || !value.trim() || undefined}>{busy ? "Checking…" : "Confirm"}</Button>
              </div>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
