import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { focusFirstInvalid } from "@/shared/lib/focusFirstInvalid";
import { fortyTwoLinkFailure } from "./fortyTwoErrors";
import { useEffect, useState } from "react";
import { useSearchParams } from "@/shared/navigation";
import { toast } from "sonner";
import { api } from "@/shared/api/client";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Field, FieldLabel } from "@/shared/ui/field";
import { confirmed } from "@/shared/lib/confirmIdentity";
import { toastError } from "@/shared/ui/toastError";
import { errorsOnFields } from "@/shared/api/errors";
import { ConfirmResumeNote } from "./confirmResume";
import { MIN_PASSWORD, useNewPassword } from "./newPassword";
import { aboutThePassword, PasswordLine } from "./PasswordPaused";
import { Checkbox } from "@/shared/ui/checkbox";
import { ErrorState } from "@/shared/ui/ErrorState";
import { Skeleton } from "@/shared/ui/skeleton";

const KEY = ["sign-in-methods"] as const;

/** My sign-in methods: 42 linked, a password set (E37-S01). Two-factor setup asks for the password when there is one. */
export function useSignInMethods(enabled = true) {
  return useQuery({ queryKey: KEY, queryFn: async () => (await api.GET("/api/me/sign-in-methods")).data as Methods, enabled });
}

type Methods = { fortyTwoLinked?: boolean; fortyTwoLogin?: string; passwordSet?: boolean; canUnlinkFortyTwo?: boolean; canRemovePassword?: boolean };
type Action = "link" | "unlink" | "remove" | "set";

async function call(action: Action, password: string | undefined, newPassword?: string, logOutOtherDevices?: boolean): Promise<Methods | { redirect: string }> {
  const proof = { body: { password } };
  const r = action === "link" ? await api.POST("/api/me/sign-in-methods/forty-two", proof)
    : action === "unlink" ? await api.DELETE("/api/me/sign-in-methods/forty-two", proof)
    : action === "remove" ? await api.DELETE("/api/me/sign-in-methods/password", proof)
    : await api.PUT("/api/me/sign-in-methods/password", { body: { newPassword, logOutOtherDevices } });
  return r.data as Methods | { redirect: string };
}

/**
 * Settings › Sign-in methods (E37-S01): 42 and a password on one account. Every change asks for proof (the password,
 * or a fresh sign-in when there is none) and the last way to sign in can't be removed.
 */
export function SignInMethodsCard() {
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const { data: methods, isPending: loading, isError, refetch, isRefetching } = useSignInMethods();
  const [pending, setPending] = useState<Action | null>(null);         // asking for the password before this
  const [password, setPassword] = useState("");
  const [empty, setEmpty] = useState(false);                             // #404: an empty password is stopped here
  const pw = useNewPassword({ next: "new-sign-in-password", again: "new-sign-in-password-again" });
  const next = pw.next;
  const [logOutOthers, setLogOutOthers] = useState(true);              // SD-1: a first password offers it, on by default

  useEffect(() => {                                                      // back from 42
    if (params.get("linked") === "forty-two") toast.success("42 is linked. You can log in with it from now on.");
    if (params.get("link-error") === "forty-two") {
      // FD-1: the backend says why (?reason=, the same codes as Log in); LF-1: no reason is the neutral line
      toast.error(fortyTwoLinkFailure(params.get("reason")));
    }
    if (params.has("linked") || params.has("link-error")) {
      params.delete("linked");
      params.delete("link-error");
      params.delete("reason");
      setParams(params, { replace: true });
    }
  }, [params, setParams]);

  const run = useMutation({
    // SD-2: SIGN_IN_AGAIN opens "Confirm it's you", then tries again
    mutationFn: ({ action, proof }: { action: Action; proof?: string }) => confirmed(() => call(action, proof, next, logOutOthers), { form: "login-methods", action: "Make the change", section: "sign-in-methods" }),
    onSuccess: (result, { action }) => {
      if ("redirect" in result) {
        window.location.assign(result.redirect);                         // to 42, and back here
        return;
      }
      queryClient.setQueryData(KEY, result);
      setPending(null);
      setPassword("");
      pw.clear();
      toast.success({ unlink: "42 is unlinked.", remove: "Your password is removed.", set: "Your password is set.", link: "" }[action]);
    },
    // a cancelled confirm says nothing (FC2-7); a paused password shows under its field, not as a toast
    onError: (error, { action }) => {
      if (aboutThePassword(error)) return;
      // SR-3 (#1800): a new password the server refuses ("Use a shorter password…") is said under it, as Change password does
      const found = action === "set" ? errorsOnFields(error, "set your password", { PASSWORD_TOO_LONG: "newPassword" }) : {};
      if (found.newPassword) pw.fail(found.newPassword);
      else toastError(error, "change how you log in");
    },
  });

  const shown = empty || aboutThePassword(run.error);
  // P1708-2: only the pressed one says it's busy; the others wait (aria-disabled) while it runs
  const runningFor = (action: Action) => run.isPending && run.variables?.action === action;
  const waiting = (action: Action) => (run.isPending && !runningFor(action)) || undefined;

  function start(action: Action) {
    if (methods?.passwordSet) setPending(action);                        // proof: the password
    else run.mutate({ action });                                         // proof: a recent sign-in
  }


  // AS-2 (#1708): never an empty "How you log in" while it loads or after a failure
  if (!methods) {
    if (loading) return <Skeleton className="h-28 max-w-xl" />;
    if (isError) return <div className="max-w-xl"><ErrorState compact what="your login methods" onRetry={refetch} retrying={isRefetching} /></div>;
    return null;
  }
  const restored = params.get("restored") === "1";                     // E37-S06: back in through support

  return (
    <div className="max-w-xl space-y-4">
      <ConfirmResumeNote form="login-methods" />
      {restored && (
        <p role="status" className="rounded-lg border border-primary/40 bg-primary/5 p-3 text-sm">You're back in. Check how you log in, so it's easier next time.</p>
      )}
      <ul className="divide-y rounded-lg border">
        <li className="flex flex-wrap items-center justify-between gap-3 p-3">
          <div>
            <p className="font-medium">42</p>
            <p className="text-sm text-muted-foreground">{methods.fortyTwoLinked ? `Linked as ${methods.fortyTwoLogin}` : "Not linked"}</p>
          </div>
          {methods.fortyTwoLinked ? (
            // SR-7 (#1800): wrapped under the name at 390, it keeps to the right edge, as at 1280
            <div className="ml-auto text-right">
              {/* AS-4 (PT-30): focusable, with its reason; a press does nothing until it can */}
              <Button variant="outline" size="sm" busy={runningFor("unlink")} aria-disabled={!methods.canUnlinkFortyTwo || waiting("unlink")}
                      aria-describedby={!methods.canUnlinkFortyTwo ? "unlink-why" : undefined}
                      onClick={() => { if (methods.canUnlinkFortyTwo && !run.isPending) start("unlink"); }}>Unlink</Button>
              {!methods.canUnlinkFortyTwo && <p id="unlink-why" className="mt-1 text-xs text-muted-foreground">Add a password first, so you can still log in.</p>}
            </div>
          ) : (
            <Button variant="outline" size="sm" busy={runningFor("link")} aria-disabled={waiting("link")} onClick={() => { if (!run.isPending) start("link"); }}>Link 42</Button>
          )}
        </li>
        <li className="flex flex-wrap items-center justify-between gap-3 p-3">
          <div>
            <p className="font-medium">Password</p>
            <p className="text-sm text-muted-foreground">{methods.passwordSet ? "Set" : "Not set"}</p>
          </div>
          {methods.passwordSet && (
            <div className="text-right">
              <Button variant="outline" size="sm" busy={runningFor("remove")} aria-disabled={!methods.canRemovePassword || waiting("remove")}
                      aria-describedby={!methods.canRemovePassword ? "remove-password-why" : undefined}
                      onClick={() => { if (methods.canRemovePassword && !run.isPending) start("remove"); }}>Remove</Button>
              {!methods.canRemovePassword && <p id="remove-password-why" className="mt-1 text-xs text-muted-foreground">Link 42 first, so you can still log in.</p>}
            </div>
          )}
        </li>
      </ul>

      {pending && (
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => {
          e.preventDefault();
          if (run.isPending) return;
          if (!password) { setEmpty(true); focusFirstInvalid(e.currentTarget); return; }   // IV6-3 (#1384)
          run.mutate({ action: pending, proof: password });
        }}>
          <label className="grid gap-1 text-sm">
            <span>Your password, to confirm</span>
            <Input id="sign-in-proof" type="password" autoComplete="current-password" value={password}
                   aria-invalid={shown || undefined} aria-describedby={shown ? "sign-in-proof-error" : undefined}
                   onChange={(e) => { setPassword(e.target.value); setEmpty(false); }} />
          </label>
          <Button type="submit" size="sm" aria-disabled={run.isPending || undefined}>Confirm</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => { setPending(null); setPassword(""); setEmpty(false); }}>Cancel</Button>
          <div className="basis-full empty:hidden"><PasswordLine id="sign-in-proof-error" empty={empty} error={run.error} /></div>
        </form>
      )}

      {!methods.passwordSet && (
        <form className="max-w-sm space-y-2" onSubmit={(e) => { e.preventDefault(); if (pw.check()) run.mutate({ action: "set" }); }}>
          <p className="text-sm font-medium">Set a password</p>
          <p className="text-xs text-muted-foreground">Then you can also log in with your Clubroom name and this password.</p>
          {/* UXM-118: the same fields as Change password, with visible names and the length rule */}
          <Field>
            <FieldLabel htmlFor="new-sign-in-password">New password</FieldLabel>
            {/* #1384: the error takes the hint's place (the same words), never beside it */}
            <Input {...pw.nextInput} aria-describedby={pw.nextError ? pw.nextInput["aria-describedby"] : "new-sign-in-password-hint"} />
            {pw.nextError || <p id="new-sign-in-password-hint" className="text-xs text-muted-foreground">Use at least {MIN_PASSWORD} characters.</p>}
          </Field>
          <Field>
            <FieldLabel htmlFor="new-sign-in-password-again">New password, again</FieldLabel>
            <Input {...pw.againInput} />
            {pw.againError}
          </Field>
          {/* SD-1 (#1188): a first password is a good moment to end sessions someone else may have */}
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={logOutOthers} onCheckedChange={(checked) => setLogOutOthers(checked)} />
            Log out other devices too
          </label>
          <Button type="submit" size="sm" busy={run.isPending}>Set password</Button>
        </form>
      )}

    </div>
  );
}
