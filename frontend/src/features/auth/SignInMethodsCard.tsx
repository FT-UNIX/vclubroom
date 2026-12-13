import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { fortyTwoFailure } from "./fortyTwoErrors";
import { useEffect, useState } from "react";
import { useSearchParams } from "@/shared/navigation";
import { toast } from "sonner";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { Button } from "@/shared/ui/button";
import { FieldMessage, FILL_IN, PASSWORDS_DIFFER, atLeast, focusFirstInvalid, invalidProps, useFormCheck } from "@/shared/ui/formCheck";
import { Input } from "@/shared/ui/input";
import { toastError } from "@/shared/ui/toastError";
import { logout } from "./logout";

const MIN = 10;
const KEY = ["sign-in-methods"] as const;

/** My sign-in methods: 42 linked, a password set (E37-S01). Two-factor setup asks for the password when there is one. */
export function useSignInMethods() {
  return useQuery({ queryKey: KEY, queryFn: async () => (await api.GET("/api/me/sign-in-methods")).data as Methods });
}

type Methods = { fortyTwoLinked?: boolean; fortyTwoLogin?: string; passwordSet?: boolean; canUnlinkFortyTwo?: boolean; canRemovePassword?: boolean };
type Action = "link" | "unlink" | "remove" | "set";

async function call(action: Action, password: string | undefined, newPassword?: string): Promise<Methods | { redirect: string }> {
  const proof = { body: { password } };
  const r = action === "link" ? await api.POST("/api/me/sign-in-methods/forty-two", proof)
    : action === "unlink" ? await api.DELETE("/api/me/sign-in-methods/forty-two", proof)
    : action === "remove" ? await api.DELETE("/api/me/sign-in-methods/password", proof)
    : await api.PUT("/api/me/sign-in-methods/password", { body: { newPassword } });
  return r.data as Methods | { redirect: string };
}

/**
 * Settings › Sign-in methods (E37-S01): 42 and a password on one account. Every change asks for proof (the password,
 * or a fresh sign-in when there is none) and the last way to sign in can't be removed.
 */
export function SignInMethodsCard() {
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const { data: methods } = useSignInMethods();
  const [pending, setPending] = useState<Action | null>(null);         // asking for the password before this
  const [password, setPassword] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [signInAgain, setSignInAgain] = useState(false);
  const [wrongProof, setWrongProof] = useState(false);                 // the server said it isn't my password
  // PT-30 (IV6-1, IV6-2): Confirm and Set password stay enabled; a press says what's wrong at the field and focuses it
  const proofCheck = useFormCheck(() => ({ password: !password ? FILL_IN : wrongProof ? "That's not your current password." : undefined }));
  const setCheck = useFormCheck(() => ({
    next: next.length < MIN ? atLeast(MIN) : undefined,
    again: again !== next ? PASSWORDS_DIFFER : undefined,
  }));

  useEffect(() => {                                                      // back from 42
    if (params.get("linked") === "forty-two") toast.success("42 is linked. You can log in with it from now on.");
    if (params.get("link-error") === "forty-two") {
      // FD-1: the backend says why (?reason=, the same codes as Log in)
      toast.error(fortyTwoFailure(params.get("reason") ?? "linked_elsewhere")!.line);
    }
    if (params.has("linked") || params.has("link-error")) {
      params.delete("linked");
      params.delete("link-error");
      params.delete("reason");
      setParams(params, { replace: true });
    }
  }, [params, setParams]);

  const run = useMutation({
    mutationFn: ({ action, proof }: { action: Action; proof?: string }) => call(action, proof, next),
    onSuccess: (result, { action }) => {
      if ("redirect" in result) {
        window.location.assign(result.redirect);                         // to 42, and back here
        return;
      }
      queryClient.setQueryData(KEY, result);
      setPending(null);
      setPassword("");
      setNext("");
      setAgain("");
      proofCheck.reset();
      setCheck.reset();
      toast.success({ unlink: "42 is unlinked.", remove: "Your password is removed.", set: "Your password is set.", link: "" }[action]);
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === "SIGN_IN_AGAIN") setSignInAgain(true);
      else if (error instanceof ApiError && error.code === "WRONG_PASSWORD") { setWrongProof(true); focusFirstInvalid(proofCheck.ref.current); }
      else toastError(error, "change how you log in");
    },
  });

  function start(action: Action) {
    if (methods?.passwordSet) setPending(action);                        // proof: the password
    else run.mutate({ action });                                         // proof: a recent sign-in
  }

  async function reauthenticate() {
    await logout().catch(() => undefined);
    window.location.assign(`/login?returnTo=${encodeURIComponent("/settings/security")}`);
  }

  if (!methods) return null;
  const restored = params.get("restored") === "1";                     // E37-S06: back in through support
  const busy = run.isPending;

  return (
    <div className="max-w-xl space-y-4">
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
            <div className="text-right">
              <Button variant="outline" size="sm" disabled={!methods.canUnlinkFortyTwo || run.isPending} onClick={() => start("unlink")}>Unlink</Button>
              {!methods.canUnlinkFortyTwo && <p className="mt-1 text-xs text-muted-foreground">Add a password first, so you can still log in.</p>}
            </div>
          ) : (
            <Button variant="outline" size="sm" disabled={run.isPending} onClick={() => start("link")}>Link 42</Button>
          )}
        </li>
        <li className="flex flex-wrap items-center justify-between gap-3 p-3">
          <div>
            <p className="font-medium">Password</p>
            <p className="text-sm text-muted-foreground">{methods.passwordSet ? "Set" : "Not set"}</p>
          </div>
          {methods.passwordSet && (
            <div className="text-right">
              <Button variant="outline" size="sm" disabled={!methods.canRemovePassword || run.isPending} onClick={() => start("remove")}>Remove</Button>
              {!methods.canRemovePassword && <p className="mt-1 text-xs text-muted-foreground">Link 42 first, so you can still log in.</p>}
            </div>
          )}
        </li>
      </ul>

      {pending && (
        <form ref={proofCheck.ref} noValidate className="flex flex-wrap items-end gap-2"
              onSubmit={(e) => { e.preventDefault(); if (!busy && proofCheck.submit()) run.mutate({ action: pending, proof: password }); }}>
          <label className="grid gap-1 text-sm">
            <span>Your password, to confirm</span>
            <Input id="sign-in-proof" type="password" autoComplete="current-password" value={password}
                   onChange={(e) => { setPassword(e.target.value); setWrongProof(false); }} {...invalidProps("sign-in-proof", proofCheck.errors.password)} />
          </label>
          <Button type="submit" size="sm" aria-disabled={busy || undefined}>Confirm</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => { setPending(null); setPassword(""); setWrongProof(false); proofCheck.reset(); }}>Cancel</Button>
          <FieldMessage id="sign-in-proof" error={proofCheck.errors.password} className="basis-full" />
        </form>
      )}

      {!methods.passwordSet && (
        <form ref={setCheck.ref} noValidate className="max-w-sm space-y-2"
              onSubmit={(e) => { e.preventDefault(); if (!busy && setCheck.submit()) run.mutate({ action: "set" }); }}>
          <p className="text-sm font-medium">Set a password</p>
          <p className="text-xs text-muted-foreground">Then you can also log in with your Clubroom name and this password.</p>
          <Input id="new-sign-in-password" type="password" autoComplete="new-password" placeholder="New password" aria-label="New password"
                 value={next} onChange={(e) => setNext(e.target.value)} {...invalidProps("new-sign-in-password", setCheck.errors.next, true)} />
          <FieldMessage id="new-sign-in-password" error={setCheck.errors.next} hint={`At least ${MIN} characters.`} />
          <Input id="new-sign-in-password-again" type="password" autoComplete="new-password" placeholder="New password again" aria-label="New password again"
                 value={again} onChange={(e) => setAgain(e.target.value)} {...invalidProps("new-sign-in-password-again", setCheck.errors.again)} />
          <FieldMessage id="new-sign-in-password-again" error={setCheck.errors.again} />
          <Button type="submit" size="sm" aria-disabled={busy || undefined}>Set password</Button>
        </form>
      )}

      {signInAgain && (
        <div role="alert" className="rounded-lg border p-3 text-sm">
          <p>For your safety, log in again first: this needs a login from the last 10 minutes.</p>
          <Button size="sm" className="mt-2" onClick={() => void reauthenticate()}>Log in again</Button>
        </div>
      )}
    </div>
  );
}
