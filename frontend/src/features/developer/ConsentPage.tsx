import { useState } from "react";
import { isolate } from "@/shared/lib/bidi";
import { usePageTitle } from "@/shared/lib/usePageTitle";
import { PAGE_TITLES } from "@/shared/lib/pageTitles";
import { useSearchParams } from "@/shared/navigation";
import { loadPage } from "@/shared/lib/loadPage";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/shared/ui/card";
import { FullPageSpinner } from "@/shared/ui/FullPageSpinner";
import { answerConsent, CONSENT_EXPIRED, useConsentRequest } from "./api";
import { ConsentLine, consentLine, NO_DIRECT_MESSAGES } from "./scopes";
import { ApiError, ConfirmCancelled, failureText } from "@/shared/api/errors";
import { logout, useMe } from "@/features/auth";
import { BadgeCheckIcon, CheckIcon } from "lucide-react";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { cn } from "@/shared/lib/utils";
import { failedLoad } from "@/shared/ui/failedLoad";

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * /oauth/consent (E20-S05; U-23, Discord's pattern): an app asks to use Clubroom as you. One plain line per
 * thing it asks for, its Verified mark when admins checked it, and all or nothing: Allow or Cancel (signing in is
 * what the app is for, E31-S01). Consent is remembered per app and set of scopes; it's asked again only for new ones.
 */
export function ConsentPage() {
  usePageTitle(PAGE_TITLES.consent);                              // PW-1 (#1613): the same title in both apps
  const [params] = useSearchParams();
  const clientId = params.get("client_id") ?? "";
  const state = params.get("state") ?? "";
  const requestQuery = useConsentRequest(clientId, params.get("scope") ?? "");
  const { data: request, isPending, error } = requestQuery;
  const { data: me } = useMe();
  const [busy, setBusy] = useState(false);
  const [nothing, setNothing] = useState(false);              // F1026-1: Allow pressed with nothing to allow
  const [failure, setFailure] = useState<string | null>(null);
  const [loggedOut, setLoggedOut] = useState(false);

  if (!clientId || !state) {
    return <Notice>This page is part of logging in to an app. Start again from the app.</Notice>;
  }
  if (loggedOut) return <Notice>You're logged out. Go back to the app and log in again with your own account.</Notice>;
  if (isPending) return <FullPageSpinner />;
  // EO-25: an app that's gone or a request that can't be allowed says why; any other failure couldn't load, with Try again
  const known = error instanceof ApiError && (error.status === 404 || error.status === 400 || error.code === "UNKNOWN_SCOPE");
  const failed = known ? null : failedLoad(requestQuery, "this request");             // MD-4: "Couldn't load this request."
  if (failed) return failed;
  if (error || !request) return <Notice>{consentFailure(error)}</Notice>;

  const scopes = request.scopes ?? [];
  // #1026 (DE-10): never allow less than is shown. A scope with no line here is listed as "Unknown access: {scope}",
  // and Allow can't go through; Cancel still answers
  const unknown = scopes.filter((scope) => !consentLine(scope, request.fortyTwoLogin));

  const granted = new Set(request.granted ?? []);
  const newScopes = scopes.filter((scope) => !granted.has(scope));
  const allowedBefore = scopes.filter((scope) => granted.has(scope));
  const returnHosts = request.returnHosts ?? [];

  async function answer(chosen: string[]) {
    if (busy) return;                                       // F1026-1: aria-disabled, so a press while busy does nothing
    setBusy(true);
    setFailure(null);
    try {
      loadPage(await answerConsent(clientId, state, chosen));
    } catch (error) {
      // #1188-1: cancelled, nothing to say; RE-1 (#1586): never the error's own text
      if (!(error instanceof ConfirmCancelled)) setFailure(failureText(error, { action: "answer this app",
        known: { [CONSENT_EXPIRED]: "This request has expired: go back to the app and log in again." } }).text);
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-md py-10">
      <Card>
        <CardHeader className="items-center text-center">
          <ClubAvatar name={request.name ?? ""} size="lg" />
          {/* A2-39: a real heading, the app's name */}
          <CardTitle><h1 className="flex items-center justify-center gap-1.5">
            {request.name}
            {request.verified && (
              <span className="inline-flex items-center gap-1 text-sm font-normal text-muted-foreground"
                    title="Verified: checked by Clubroom admins">
                <BadgeCheckIcon aria-hidden="true" className="size-4 text-primary" /> Verified
                <span className="sr-only">: checked by Clubroom admins</span>
              </span>
            )}
          </h1></CardTitle>
          <CardDescription>
            {/* DV-37: the maker's Clubroom name, which an app's free-text maker name can't fake */}
            Made by {isolate(request.ownerName)}{request.ownerHandle && <> (@{request.ownerHandle})</>}
            {request.homepageUrl && (
              <> · <a href={request.homepageUrl} target="_blank" rel="noopener noreferrer" className="text-link underline underline-offset-4">
                {hostOf(request.homepageUrl)}</a></>
            )}
          </CardDescription>
          {me && (
            <p className="text-xs text-muted-foreground">
              Logged in as @{me.login} ·{" "}
              <button type="button" className="text-link underline underline-offset-4" aria-disabled={busy || undefined}
                      onClick={() => { if (!busy) void logout().catch(() => undefined).then(() => setLoggedOut(true)); }}>Not you?</button>
            </p>
          )}
        </CardHeader>
        <CardContent className="space-y-4 text-sm">
          {request.description && <p dir="auto">{request.description}</p>}
          <div>
            {/* DV-38: asking for more leads with what's new; what you already allowed is marked as such */}
            <p className="mb-2 font-medium"><bdi translate="no">{request.name}</bdi>{allowedBefore.length > 0 ? " now also wants to:" : " wants to:"}</p>
            <ul id="consent-scopes" className="space-y-2" aria-describedby={nothing ? "consent-nothing" : undefined}>
              {[...newScopes, ...allowedBefore].map((scope) => (
                <li key={scope} className="flex items-start gap-2">
                  <CheckIcon aria-hidden="true" className={cn("mt-0.5 size-4 shrink-0", granted.has(scope) ? "text-muted-foreground" : "text-primary")} />
                  <span>
                    {allowedBefore.length > 0 && !granted.has(scope) && <strong className="mr-1">New:</strong>}
                    {unknown.includes(scope) ? <>Unknown access: <code>{scope}</code></> : <ConsentLine scope={scope} fortyTwoLogin={request.fortyTwoLogin} />}
                    {granted.has(scope) && <span className="text-muted-foreground"> (already allowed)</span>}
                  </span>
                </li>
              ))}
            </ul>
            {nothing && <p id="consent-nothing" role="alert" className="mt-2 text-destructive-ink">Choose at least one thing this app may do.</p>}
            <p className="mt-2 text-muted-foreground">{NO_DIRECT_MESSAGES}</p>
          </div>
          {/* DV-39: where answering sends you, so a lookalike app shows its own address */}
          {returnHosts.length === 1 && <p>You'll go back to <strong className="wrap-anywhere">{returnHosts[0]}</strong>.</p>}
          {returnHosts.length > 1 && <p>You'll go back to one of: <strong className="wrap-anywhere">{returnHosts.join(", ")}</strong>.</p>}
          <p className="text-muted-foreground">It keeps this access until you remove it, even when you're not using it. Remove it any time in Settings › Connected apps.</p>
          {!request.verified && (
            <p className="text-muted-foreground">Clubroom admins haven't checked this app. Allow only apps you trust.</p>
          )}
          {failure && <p role="alert" className="text-destructive-ink">{failure}</p>}
        </CardContent>
        <CardFooter className="flex-col-reverse gap-2 sm:flex-row sm:justify-between">
          <Button variant="ghost" className="w-full sm:w-auto" aria-disabled={busy || undefined}
                  onClick={() => { if (!busy) void answer([]); }}>Cancel</Button>   {/* PT-30: stays focusable while busy */}
          {/* F1026-1 (FC2-5): Allow stays pressable; nothing to allow says so at the list, and working reads Allowing… */}
          <Button className="w-full sm:w-auto" aria-disabled={busy || unknown.length > 0 || undefined}
                  aria-describedby={unknown.length > 0 ? "consent-unknown" : undefined}
                  onClick={() => {
                    if (unknown.length > 0) return;                          // DE-10: never allow what isn't shown
                    if (scopes.length === 0) { setNothing(true); return; }
                    void answer(scopes);                                    // exactly the scopes listed
                  }}>
            {busy ? "Allowing…" : "Allow"}
          </Button>
        </CardFooter>
        {unknown.length > 0 && (
          <p id="consent-unknown" className="px-6 pb-6 text-sm text-destructive-ink">
            This app asks for access Clubroom doesn't know, so you can't allow it. Tell the app's developer.
          </p>
        )}
      </Card>
    </div>
  );
}

/**
 * Why the request couldn't be shown (#1026): the app is gone, it asked for something Clubroom doesn't have, or the
 * server failed. A bad redirect never gets here: the authorization server refuses it on its own page first.
 */
function consentFailure(error: Error | null): string {
  if (error instanceof ApiError && error.status === 404) return "This app doesn't exist any more.";
  if (error instanceof ApiError && error.code === "UNKNOWN_SCOPE") {
    return "This app asked for something Clubroom doesn't offer.";                 // MD-4 (#1026)
  }
  if (error instanceof ApiError && error.status === 400) return "This app's request isn't valid. Start again from the app.";
  return "Something went wrong on our side, so the request can't be shown. Reload the page, or try again later.";
}

function Notice({ children }: { children: string }) {
  return <p className="mx-auto max-w-md py-10 text-sm">{children}</p>;
}
