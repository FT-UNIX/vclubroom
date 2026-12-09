import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Navigate, useNavigate, useSearchParams } from "@/shared/navigation";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { loadPage } from "@/shared/lib/loadPage";
import { safeReturnTo } from "@/shared/lib/safeReturnTo";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";
import { Field, FieldLabel } from "@/shared/ui/field";
import { FullPageSpinner } from "@/shared/ui/FullPageSpinner";
import { Input } from "@/shared/ui/input";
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

  useEffect(() => setError(null), [recovery]);

  if (isPending) return <FullPageSpinner />;
  if (!waiting) return <Navigate to={`/login?returnTo=${encodeURIComponent(returnTo)}`} replace />;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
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
      setValue("");
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    await logout().catch(() => undefined);
    queryClient.clear();                     // nothing cached in this tab survives a sign-out
    queryClient.setQueryData(["auth", "two-factor"], false);
  }

  const ready = recovery ? value.trim().length >= 10 : value.replace(/\s/g, "").length === 6;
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
            <Field>
              <FieldLabel htmlFor="second-factor">{recovery ? "Recovery code" : "Code"}</FieldLabel>
              <Input
                id="second-factor"
                key={recovery ? "recovery" : "code"}
                autoFocus
                autoComplete={recovery ? "off" : "one-time-code"}
                inputMode={recovery ? "text" : "numeric"}
                maxLength={recovery ? 32 : 7}
                aria-invalid={!!error}
                value={value}
                onChange={(event) => setValue(event.target.value)}
              />
            </Field>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <Button type="submit" className="w-full" disabled={!ready || busy}>{busy ? "Checking…" : "Continue"}</Button>
          </form>
          <div className="mt-4 flex flex-wrap justify-between gap-2 text-sm">
            <Button variant="link" className="h-auto px-0" onClick={() => { setRecovery(!recovery); setValue(""); }}>
              {recovery ? "Use a code from the app" : "Use a recovery code instead"}
            </Button>
            <Button variant="link" className="h-auto px-0 text-muted-foreground" onClick={signOut}>Sign out</Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
