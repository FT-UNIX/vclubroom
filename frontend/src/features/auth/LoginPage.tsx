import { zodResolver } from "@hookform/resolvers/zod";
import { clearLoginViaLink } from "./viaLink";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from "@/shared/navigation";
import { z } from "zod/mini";   // the tree-shakable build (E43-S15)
import { api } from "@/shared/api/client";
import { ApiError, failureText } from "@/shared/api/errors";
import { loadPage } from "@/shared/lib/loadPage";
import { safeReturnTo } from "@/shared/lib/safeReturnTo";
import { usePageTitle } from "@/shared/lib/usePageTitle";
import { Button, buttonVariants } from "@/shared/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/shared/ui/field";
import { Duck } from "@/shared/ui/Duck";
import { FullPageSpinner, useSlow } from "@/shared/ui/FullPageSpinner";
import { Input } from "@/shared/ui/input";
import { Separator } from "@/shared/ui/separator";
import { fortyTwoFailure } from "./fortyTwoErrors";
import { peekReturnTo, rememberReturnTo, resumesOnServer } from "./returnTo";
import { useSecondFactorWaiting } from "./SecondFactorPage";
import { useMe, useWhoAmI } from "./useMe";
import { ServerAway } from "./ServerAway";
import { LOGGED_OUT_ELSEWHERE } from "@/shared/lib/signedInAs";


const loginSchema = z.object({
  username: z.string().check(z.trim(), z.minLength(1, "Enter your Clubroom name.")),
  password: z.string().check(z.minLength(1, "Enter your password.")),
});

/**
 * WR-6 (#1748, EF-4b): while it can't yet tell who's here. With the API down that never ends, so past 10 s it's the
 * same away state members' pages show ("Clubroom is updating" for a 503, …), never "This is taking longer than usual."
 */
function LoginWaiting() {
  const { state } = useWhoAmI();
  const slow = useSlow();
  return slow && state === "unknown" ? <ServerAway /> : <FullPageSpinner />;
}

/** Back to signing in to an app (E20-S05): the backend's page. */
function ResumeOnServer({ to }: { to: string }) {
  useEffect(() => loadPage(to, { replace: true }), [to]);
  return <FullPageSpinner />;
}

export function LoginPage() {
  const loggedOutElsewhere = useLoggedOutElsewhere();
  usePageTitle("Log in");                                         // "Log in · Clubroom", like every other page
  const { data: me, isPending } = useMe();
  const [params] = useSearchParams();
  // FD-2: back from a failed Log in with 42 (?error, no ?returnTo), the page they came for is still remembered
  const asked = params.has("returnTo") ? safeReturnTo(params.get("returnTo")) : (peekReturnTo() ?? "/");
  // PW-2 (#1613, F351-3): a redirect keeps the address's #part on Log in's own address (the server never sees it), so
  // it goes back on: /settings/developer#tokens lands at the tokens, not the top
  const { hash } = useLocation();
  const returnTo = hash && !asked.includes("#") ? `${asked}${hash}` : asked;
  // FD-10 (U-179 A, #1309): someone only in the Piscine gets no account; not a fault, so a status, not an error.
  // The design lead: when it's there, it's the only notice on the page.
  const piscine = params.get("failure") === "piscine";
  const notice = loggedOutElsewhere ? "You logged out in another tab."
    : params.has("error") || piscine ? ""
    // RD-2 (#1236, AN-1): only for someone whose old login the 1.5.0 cut just ended; a normal visit says nothing
    : params.get("ended") === "update" ? "We've updated Clubroom. Log in again to carry on."
    : params.get("ended") === "1" ? "Your session ended. Log in again to carry on." : "";
  const failure = piscine || params.get("error") === "link" ? null : fortyTwoFailure(params.get("error"));
  const loggedOut = params.get("loggedOut");                      // SD-3: "1", or "42" after Log in with 42
  const { data: waiting, isPending: checkingWaiting } = useSecondFactorWaiting(!isPending && !me);

  if (isPending || (!me && checkingWaiting)) return <LoginWaiting />;
  // The password or Login with 42 was right, and a code is still needed (E23-S02): a reload, or a page that needs sign-in.
  if (!me && waiting) return <Navigate to={`/login/two-factor?returnTo=${encodeURIComponent(returnTo)}`} replace />;
  // Logged in already, or just now through the form below (it puts the user in the ["me"] cache).
  // EF-1c (#1582): the tab opened from a page whose session ended: it closes itself, or says to go back
  if (me && params.get("popup") === "1") return <LoggedInGoBack />;
  if (me) return resumesOnServer(returnTo) ? <ResumeOnServer to={returnTo} /> : <Navigate to={returnTo} replace />;

  function loginWith42() {
    // EF-1c: a new tab from an ended session comes back here after 42, to close or say "go back"
    rememberReturnTo(params.get("popup") === "1" ? "/login?popup=1" : returnTo);   // the backend always returns to "/", PostLoginRedirect resumes from there
    window.location.assign("/oauth2/authorization/fortytwo");   // full-page navigation, not fetch
  }

  return (
    <div className="mx-auto max-w-sm py-10">
      <div className="mb-4 flex flex-col items-center gap-2 text-center">
        <Duck pose="idle" size={80} />
        <p className="font-display text-[2.125rem] leading-none">Come on in</p>
      </div>
      {loggedOut && (
        <div role="status" className="mb-4 rounded-xl border bg-card p-3 text-sm">
          <p className="font-semibold">You've logged out.</p>
          {/* SD-5: logging out of Clubroom leaves the browser logged in to 42, where "Log in with 42" goes straight through */}
          {loggedOut === "42" && (
            <p className="mt-1 text-muted-foreground">
              Logged in on someone else's device? Also log out of{" "}
              <a href="https://intra.42.fr" target="_blank" rel="noopener noreferrer" className="font-semibold text-link hover:underline">42 intra</a>.
            </p>
          )}
        </div>
      )}
      <Card>
        <CardHeader>
          <CardTitle className="text-xl"><h1>Log in to Clubroom</h1></CardTitle>{/* FV-5 (#1741): the page's heading */}
          <CardDescription>
            42 students use their intra account. Staff and partners use the account an admin created for them.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {/* F408-3: one status region, there (empty) from the first render, so its text is announced when it arrives;
              EF-1 (#1221): why they're here after the session ended under a page */}
          <p role="status" className={notice ? "rounded-lg bg-muted px-3 py-2 text-sm" : "sr-only"}>{notice}</p>
          {!piscine && params.get("error") === "link" && (
            <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {/* SD-9 (#1771): the dead link's words, as on its own page */}
              This login link doesn't work any more. It was already used, or it's too old. Ask for a new one, and say an
              admin sent you a link. <Link to="/cant-log-in?what=OTHER" className="font-semibold text-link underline underline-offset-4">Can't log in?</Link>
            </p>
          )}
          {piscine && (
            <div role="status" className="space-y-2 rounded-lg bg-muted px-3 py-2 text-sm">
              <p>Clubroom is for 42 students. It opens for you when you start the 42 cursus. Until then, you can look at clubs and campus events like any visitor.</p>
              <Link to="/clubs" className={buttonVariants({ variant: "outline", size: "sm" })}>Browse clubs</Link>
            </div>
          )}
          {/* LG-3 (#1363): 42 itself refuses or is down: said before anyone tries */}
          {!failure && <FortyTwoBanner />}
          {failure && (
            <div role="alert" className="space-y-1 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
              <p>{failure.line}</p>
              {failure.help && (
                <Link to={`/cant-log-in?what=${failure.help}`} className="font-semibold text-link underline underline-offset-4">Can't log in?</Link>
              )}
            </div>
          )}
          <Button size="lg" className="w-full" onClick={loginWith42}>
            {failure?.retry === "again" ? "Try again with 42" : "Log in with 42"}
          </Button>
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <Separator className="flex-1" />
            or
            <Separator className="flex-1" />
          </div>
          <LocalLoginForm returnTo={returnTo} focusPassword={!!failure?.focusPassword} />
          {/* LP-1 (#1666): one link, as the failure box has (help-support.md: never "Contact support"); while the box
              offers its own, with the reason, it's the only one */}
          {!failure?.help && <p className="text-center text-sm"><Link to="/cant-log-in" className="text-link underline underline-offset-4 pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center">Can't log in?</Link></p>}
          {/* #1593: what logging in shares, before anyone does (privacy-page.md: linked from Log in) */}
          <p className="text-center text-sm text-muted-foreground"><Link to="/privacy" className="inline-flex items-center text-link underline underline-offset-4 pointer-coarse:min-h-11">Privacy</Link></p>
        </CardContent>
      </Card>
    </div>
  );
}

function LocalLoginForm({ returnTo, focusPassword = false }: { returnTo: string; focusPassword?: boolean }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const form = useForm({ resolver: zodResolver(loginSchema), defaultValues: { username: "", password: "" } });
  // LG-2: after app_rejected the password is the way in
  useEffect(() => { if (focusPassword) form.setFocus("password"); }, [focusPassword, form]);
  const { errors, isSubmitting } = form.formState;
  const [disabled, setDisabled] = useState(false);              // #1771: a disabled account, told how to ask

  const onSubmit = form.handleSubmit(async (credentials) => {
    clearLoginViaLink();                                       // 691-1 (#1400): a password login isn't the link's
    setDisabled(false);
    try {
      const { data } = await api.POST("/api/auth/login", { body: credentials });
      queryClient.setQueryData(["me"], data ?? null);   // LoginPage re-renders and redirects to returnTo
    } catch (error) {
      if (error instanceof ApiError && error.code === "TWO_FACTOR_REQUIRED") {
        queryClient.setQueryData(["auth", "two-factor"], true);
        navigate(`/login/two-factor?returnTo=${encodeURIComponent(returnTo)}`);
        return;
      }
      // FC2 (#1222): past a wrong password, the shared words: too many tries (the proxy's LOGIN_RATE_LIMITED, DZ-6),
      // offline, or our side (a 5xx)
      // #1771 (FD-1): a disabled account in its own words, never the club-owner line
      if (error instanceof ApiError && error.code === "ACCOUNT_DISABLED") setDisabled(true);
      form.setError("root", {
        message: error instanceof ApiError && error.code === "ACCOUNT_DISABLED"
          ? "This account is disabled. If you think that's a mistake, tell us."
          : error instanceof ApiError && error.status === 401
          ? "That Clubroom name or password isn't right."
          : failureText(error, { action: "log in" }).text,
      });
    }
  });

  return (
    // #1564: method="post", so a submit before the page's code has loaded never puts the password in the address (a
    // GET /login?username=…&password=…). No action: it posts to this very address, so ?returnTo= stays, and changes
    // nothing without code
    <form method="post" noValidate onSubmit={(event) => { if (isSubmitting) { event.preventDefault(); return; } void onSubmit(event); }}>
      <noscript>
        <p className="mb-3 text-sm">
          Clubroom needs JavaScript to log in. Use <a href="/oauth2/authorization/fortytwo" className="text-link underline underline-offset-4">Log in with 42</a>, or turn JavaScript on.
        </p>
      </noscript>
      <FieldGroup>
        <Field data-invalid={!!errors.username}>
          <FieldLabel htmlFor="username">Clubroom name</FieldLabel>
          <Input id="username" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} aria-invalid={!!errors.username} {...form.register("username")} />
          <FieldError errors={[errors.username]} />
        </Field>
        <Field data-invalid={!!errors.password}>
          <FieldLabel htmlFor="password">Password</FieldLabel>
          <Input
            id="password"
            type="password"
            autoComplete="current-password"
            aria-invalid={!!errors.password}
            {...form.register("password")}
          />
          <FieldError errors={[errors.password]} />
        </Field>
        <FieldError errors={[errors.root]} />
        {disabled && <Link to="/cant-log-in?what=OTHER" className="text-sm font-semibold text-link underline underline-offset-4">Can't log in?</Link>}
        {/* FR-1 (#1702, PT-30): busy, not disabled, so focus stays on it; Enter while it works does nothing */}
        <Button type="submit" variant="outline" busy={isSubmitting}>
          {isSubmitting ? "Logging in…" : "Log in with password"}
        </Button>
        {/* LY-5 (#1812): a 44 px row on touch, the text as it was */}
        <Link to="/forgot-password" className="flex items-center justify-center text-link text-sm underline underline-offset-4 pointer-coarse:min-h-11">Forgot password?</Link>
      </FieldGroup>
    </form>
  );
}

/**
 * LG-3 (#1363, FD-3): when the server's 42 check says 42 refuses our app or is down, the login page says so before
 * anyone tries. Nothing while it works, or while the check can't be read.
 */
function FortyTwoBanner() {
  const { data } = useQuery({
    queryKey: ["login-status"],
    queryFn: async () => (await api.GET("/api/public/login-status")).data,
    staleTime: 60_000,
    retry: false,
  });
  if (data?.fortyTwo !== "refused" && data?.fortyTwo !== "down") return null;
  return (
    <p role="status" className="rounded-lg bg-muted px-3 py-2 text-sm">
      Log in with 42 isn't working right now. We're fixing it. If you've set a password, you can use it.
    </p>
  );
}

/** F408-3: once, after this tab reloaded because another tab logged out (followSessionAcrossTabs leaves the note). */
function useLoggedOutElsewhere(): boolean {
  const [noted, setNoted] = useState(false);       // read after hydrating: the server render can't know
  useEffect(() => {
    try {
      if (sessionStorage.getItem(LOGGED_OUT_ELSEWHERE) !== "1") return;
      sessionStorage.removeItem(LOGGED_OUT_ELSEWHERE);
      setNoted(true);
    } catch { /* storage off: no note */ }
  }, []);
  return noted;
}

/** EF-1c (#1582): logged in, in the tab the other page opened; that page carries on by itself (followSessionAcrossTabs). */
function LoggedInGoBack() {
  useEffect(() => { window.close(); }, []);                         // a tab a script opened may close; else the line stays
  return (
    <div className="mx-auto max-w-sm py-16 text-center">
      <p role="status" className="text-lg">You're logged in. Go back to your other tab.</p>
    </div>
  );
}
