import { useQuery, useQueryClient } from "@tanstack/react-query";
import { HIT_AREA_44 } from "@/shared/ui/hitArea";
import { usePageTitle } from "@/shared/lib/usePageTitle";
import { useEffect, useRef, useState } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "@/shared/navigation";
import { api } from "@/shared/api/client";
import { ApiError, failureText } from "@/shared/api/errors";
import { loadPage } from "@/shared/lib/loadPage";
import { safeReturnTo } from "@/shared/lib/safeReturnTo";
import { Button, buttonVariants } from "@/shared/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";
import { FullPageSpinner } from "@/shared/ui/FullPageSpinner";
import { CodeField, codeReady, notReadyWords } from "./CodeField";
import { logout } from "./logout";
import { endSessionHere } from "./sessionEnd";
import { resumesOnServer } from "./returnTo";
import { clearLoginViaLink, loginViaLink } from "./viaLink";

const WRONG_CODE = ["TWO_FACTOR_CODE_WRONG", "TWO_FACTOR_RECOVERY_CODE_WRONG"];

/** Whether this browser's sign-in waits for a code (E23-S02). */
export function useSecondFactorWaiting(enabled = true) {
  return useQuery({
    queryKey: ["auth", "two-factor"],
    queryFn: async () => (await api.GET("/api/auth/two-factor")).data?.waiting ?? false,
    enabled,
    staleTime: 0,
    gcTime: 0,                                   // never trusted from an earlier visit
  });
}

/**
 * /login/two-factor (E23-S02): after the password, or after Login with 42, an account with a second factor gives a
 * code from its authenticator app, or a recovery code. Then on to where the person was going.
 */
export function SecondFactorPage() {
  const { data: waiting, isPending, isError, refetch, isRefetching } = useSecondFactorWaiting();
  const [params] = useSearchParams();
  const returnTo = safeReturnTo(params.get("returnTo"));
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [recovery, setRecovery] = useState(false);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  // #1183 (R5A-2): the sign-in waits 5 minutes. Running out says so, instead of quietly becoming the login form.
  const [expired, setExpired] = useState(false);
  // #1400 (SD-9): the admin's sign-in link this login came from was used elsewhere or ran out before the code
  const [deadLink, setDeadLink] = useState(false);
  const [seen, setSeen] = useState(false);
  if (waiting && !seen) setSeen(true);
  // F348-2: only the server's answer (no longer waiting) or the 5-minute timer means it took too long; a check that
  // failed (the network) says it couldn't check, with Try again
  const timedOut = expired || (seen && waiting === false && !isPending);
  usePageTitle(deadLink ? "This login link doesn't work any more" : timedOut ? "Log in again" : "Two-factor login");

  useEffect(() => setError(null), [recovery]);

  if (deadLink) return <DeadLink />;
  if (isPending) return <FullPageSpinner />;
  if (timedOut) return <TookTooLong returnTo={returnTo} />;
  if (isError && waiting === undefined) {                 // a failed re-check keeps the form and what's typed
    return (
      <div className="mx-auto max-w-sm space-y-3 py-10">
        {/* F348-5: the page keeps its heading while the check failed */}
        <h1 className="text-xl font-semibold">Two-factor login</h1>
        <p role="alert" className="text-sm">
          Couldn't check your login.{" "}
          <Button variant="link" className={`h-auto p-0 ${HIT_AREA_44}`} aria-disabled={isRefetching || undefined}
                  onClick={() => { if (!isRefetching) void refetch(); }}>Try again</Button>
        </p>
      </div>
    );
  }
  if (!waiting) return <Navigate to={`/login?returnTo=${encodeURIComponent(returnTo)}`} replace />;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (!codeReady(value, recovery)) {                     // PW-C: say why, rather than a greyed-out button
      setError(notReadyWords(recovery));
      field.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const body = recovery ? { recoveryCode: value.trim() } : { code: value.trim() };
      const { data } = await api.POST("/api/auth/two-factor", { body });
      queryClient.setQueryData(["me"], data ?? null);
      clearLoginViaLink();
      // After Login with 42, returnTo is "/" here and PostLoginRedirect resumes the remembered page. The cached
      // "waiting" stays as it is: turning it false here would send this page to the login form before it leaves.
      if (resumesOnServer(returnTo)) loadPage(returnTo, { replace: true });
      else navigate(returnTo, { replace: true });
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === "NO_SIGN_IN_WAITING") {
        setExpired(true);                                          // the 5 minutes ran out
        return;
      }
      if (caught instanceof ApiError && caught.code === "SIGN_IN_LINK_INVALID") {
        setValue("");                                              // the code is spent with the link: never kept
        clearLoginViaLink();
        setDeadLink(true);                                         // never "wrong code": the link is what's gone
        return;
      }
      // FC2-7: never an exception's own message. A wrong or locked code is the server's own line (it counts the minutes)
      // SX-2 (#1676): the server's line only for a wrong code (it counts the tries); anything else in our words
      // #1771: locked says how long to wait (failure-copy :332), never "That code didn't work" to someone who'd keep trying
      setError(caught instanceof ApiError && caught.code === "TWO_FACTOR_LOCKED" ? failureText(caught, { action: "check the code" }).text
        : caught instanceof ApiError && WRONG_CODE.includes(caught.code ?? "") && caught.problem?.detail
        ? caught.problem.detail : "That code didn't work. Try again.");
      // PW-C: what was typed stays, selected, so a typo is fixed and a new code typed straight over it
      requestAnimationFrame(() => { field.current?.focus(); field.current?.select(); });
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    await logout().catch(() => undefined);
    // #1188: every tab, then a full load of Log in, nothing kept in memory. The code step doesn't say whether this
    // sign-in came through 42, so Log in also says they may still be logged in at 42 intra (SD-5).
    endSessionHere(true);
  }

  return (
    <div className="mx-auto max-w-sm py-10">
      <Card>
        <CardHeader>
          <CardTitle className="text-xl"><h1>Two-factor login</h1></CardTitle>   {/* A2-38: a real heading */}
          <CardDescription>
            {recovery ? "Enter one of your recovery codes. Each one works once." : "Enter the 6-digit code from your authenticator app."}{" "}
            Enter the code within 5 minutes.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="space-y-4" noValidate>
            <CodeField id="second-factor" label="Code" value={value} onChange={(next) => { setValue(next); setError(null); }}
                       recovery={recovery} onRecovery={(on) => { setRecovery(on); setValue(""); }} error={error} autoFocus inputRef={field}
                       lostTo="/cant-log-in?what=LOST_2FA" />
            <Button type="submit" className="w-full" disabled={busy} focusableWhenDisabled aria-busy={busy || undefined}>
              {busy ? "Checking…" : "Continue"}
            </Button>
          </form>
          <div className="mt-2 text-sm">
            <Button variant="link" className="h-auto min-h-11 px-0 pointer-coarse:px-0 text-muted-foreground" onClick={signOut}>Log out</Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

/**
 * #1400 (SD-9, shared-devices.md /sign-in-link): the admin's link this login came from doesn't work any more (used
 * elsewhere, or too old), so the code can't finish it. Its title takes focus (PT-2).
 */
function DeadLink() {
  const queryClient = useQueryClient();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <div className="mx-auto max-w-sm py-10">
      <Card>
        <CardHeader>
          <CardTitle className="text-xl">
            <h1 ref={heading} tabIndex={-1} className="outline-hidden">This login link doesn't work any more</h1>
          </CardTitle>
          <CardDescription>It was already used, or it's too old. Ask for a new one, and say an admin sent you a link.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          <Link to="/cant-log-in" className={buttonVariants({ className: "w-full" })}>Can't log in?</Link>
          <Link to="/login" className={buttonVariants({ variant: "outline", className: "w-full" })}
                onClick={() => queryClient.setQueryData(["auth", "two-factor"], false)}>Go to the login page</Link>
        </CardContent>
      </Card>
    </div>
  );
}

/** The sign-in waited too long for its code: say so, with the way back (R5A-2). */
function TookTooLong({ returnTo }: { returnTo: string }) {
  const queryClient = useQueryClient();
  const [viaLink] = useState(loginViaLink);                        // #1400 (SD-9): the link is what to open again
  // F348-1: a real heading, focused on arrival so it's read (PT-35), rather than a title whose role=alert hid it
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <div className="mx-auto max-w-sm py-10">
      <Card>
        <CardHeader>
          <CardTitle className="text-xl">
            <h1 ref={heading} tabIndex={-1} className="outline-hidden">
              {viaLink ? "That took too long. Open the link from your email again." : "That took too long. Log in again."}
            </h1>
          </CardTitle>
          <CardDescription>For your safety, a login waits 5 minutes for its code.</CardDescription>
        </CardHeader>
        <CardContent>
          <Link to={`/login?returnTo=${encodeURIComponent(returnTo)}`} className={buttonVariants({ className: "w-full" })}
                onClick={() => queryClient.setQueryData(["auth", "two-factor"], false)}>Log in</Link>
        </CardContent>
      </Card>
    </div>
  );
}
