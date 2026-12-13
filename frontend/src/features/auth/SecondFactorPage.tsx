import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "@/shared/navigation";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { loadPage } from "@/shared/lib/loadPage";
import { safeReturnTo } from "@/shared/lib/safeReturnTo";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";
import { FullPageSpinner } from "@/shared/ui/FullPageSpinner";
import { CodeField, codeReady, notReadyWords } from "./CodeField";
import { logout } from "./logout";
import { resumesOnServer } from "./returnTo";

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
  const { data: waiting, isPending } = useSecondFactorWaiting();
  const [params] = useSearchParams();
  const returnTo = safeReturnTo(params.get("returnTo"));
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [recovery, setRecovery] = useState(false);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => setError(null), [recovery]);

  if (isPending) return <FullPageSpinner />;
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
      // After Login with 42, returnTo is "/" here and PostLoginRedirect resumes the remembered page. The cached
      // "waiting" stays as it is: turning it false here would send this page to the login form before it leaves.
      if (resumesOnServer(returnTo)) loadPage(returnTo, { replace: true });
      else navigate(returnTo, { replace: true });
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === "NO_SIGN_IN_WAITING") {
        queryClient.setQueryData(["auth", "two-factor"], false);   // back to the login page
        return;
      }
      setError(caught instanceof Error ? caught.message : "That didn't work. Please try again.");
      // PW-C: what was typed stays, selected, so a typo is fixed and a new code typed straight over it
      requestAnimationFrame(() => { field.current?.focus(); field.current?.select(); });
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    await logout().catch(() => undefined);
    queryClient.clear();                     // nothing cached in this tab survives a sign-out
    queryClient.setQueryData(["auth", "two-factor"], false);
  }

  return (
    <div className="mx-auto max-w-sm py-10">
      <Card>
        <CardHeader>
          <CardTitle className="text-xl">Two-factor sign-in</CardTitle>
          <CardDescription>
            {recovery ? "Enter one of your recovery codes. Each one works once." : "Enter the 6-digit code from your authenticator app."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="space-y-4" noValidate>
            <CodeField id="second-factor" label="Code" value={value} onChange={(next) => { setValue(next); setError(null); }}
                       recovery={recovery} onRecovery={(on) => { setRecovery(on); setValue(""); }} error={error} autoFocus inputRef={field} />
            <Button type="submit" className="w-full" disabled={busy} focusableWhenDisabled aria-busy={busy || undefined}>
              {busy ? "Checking…" : "Continue"}
            </Button>
          </form>
          <div className="mt-2 text-sm">
            <Button variant="link" className="h-auto min-h-11 px-0 text-muted-foreground" onClick={signOut}>Sign out</Button>
          </div>
          {/* SR-1b (phone-web.md): a way out for someone with neither their phone nor their codes */}
          <p className="mt-3 text-sm">
            <Link to="/cant-log-in?what=LOST_2FA" className="inline-flex items-center text-link underline underline-offset-4 pointer-coarse:min-h-11">Lost your phone and codes?</Link>
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
