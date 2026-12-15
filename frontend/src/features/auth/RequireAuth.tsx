import { type ReactNode, useEffect, useState } from "react";
import { ErrorView } from "@/app/ErrorView";
import { onDemand } from "@/shared/ui/onDemand";
import { Navigate, useLocation } from "@/shared/navigation";
import { focusWasInMainAtEnd, useMembersPage, useSessionEnded } from "@/shared/lib/sessionEnded";
import { FullPageSpinner } from "@/shared/ui/FullPageSpinner";
import { ClubLinkLoggedOut, clubAddressOf } from "./ClubLinkLoggedOut";
import { ServerAway } from "./ServerAway";
import { useWhoAmI } from "./useMe";
import { endedByUpdateOnArrival } from "@/shared/lib/sessionEnded";

// E21-S02: shown once or never (a first login, a reset password, an admin's two-factor setup), so they load when needed.
// LZ-3 (#1697): a gate that can't load says so in place of the page, as a page would (P1697-1, PT-9: offline, a deploy,
// or "Couldn't load this page"); a welcome that can't load waits for next time.
const AdminSetupGate = onDemand(() => import("./AdminSetupGate").then((m) => m.AdminSetupGate));
const WelcomeDialog = onDemand(() => import("./WelcomeDialog").then((m) => m.WelcomeDialog));
const ChooseNewPasswordGate = onDemand(() => import("./ChooseNewPasswordGate").then((m) => m.ChooseNewPasswordGate));
const AdminAccountSetup = onDemand(() => import("./AdminAccountSetup").then((m) => m.AdminAccountSetup));
const gateFailed = (retry: () => void, error: unknown) => <ErrorView error={error} onRetry={retry} />;

/**
 * Logged-out visitors go to /login?returnTo=<this page> and come back here after logging in. An administrator
 * without a second factor sees only its setup (E23-S03).
 */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { me, state } = useWhoAmI();
  const location = useLocation();
  const ended = useSessionEnded();
  useMembersPage();
  // Sticky: a refetch of "me" (window focus, live reconnect) right after the setup must not take the recovery codes
  // off screen before they're saved. The gate closes when its panel says they are.
  const [setupOpen, setSetupOpen] = useState(false);
  // Once they've saved the codes, "me" still says the setup is needed until its refetch lands: that stale answer
  // mustn't open the gate again (it stayed open until a reload, e.g. on an app's consent page).
  const [setupDone, setSetupDone] = useState(false);
  if ((me?.twoFactorSetupRequired || me?.adminSetup === "TWO_FACTOR") && !setupOpen && !setupDone) setSetupOpen(true);
  if (state === "loading") return <FullPageSpinner />;
  if (state === "unknown") return <ServerAway />;          // EF-1 (#1136): no answer is not "logged out"
  if (!me) {
    const opened = location.pathname + location.search + location.hash;   // F351-3, LO-1: the #hash too (#tokens survives)
    // SWW-2 (#1611): a login the 1.5.0 cut ended says so on Log in, also on a fresh visit
    const login = `/login?${endedByUpdateOnArrival() ? "ended=update&" : ""}returnTo=${encodeURIComponent(opened)}`;
    const club = clubAddressOf(location.pathname);
    if (club) return <ClubLinkLoggedOut slug={club} opened={opened} login={login} />;   // UXW-68: its public page, if any
    return <Navigate to={login} replace />;
  }
  // U-293 A (#1436): the session ended under a members' page: none of it stays on screen (its data is gone too), the
  // URL stays, and the banner above says the same. Public pages aren't behind this, so they keep rendering.
  if (ended) return <EndedLine />;
  // FR-E1 (#1338): the first admin sets up their account, then two-factor login; a later login resumes where they were
  if (me.adminSetup === "ACCOUNT") return <AdminAccountSetup me={me} loading={<FullPageSpinner />} failed={gateFailed} />;
  if (me.passwordChangeRequired) return <ChooseNewPasswordGate me={me} loading={<FullPageSpinner />} failed={gateFailed} />;   // E37-S06
  if (setupOpen) {
    return (
      <AdminSetupGate firstRun={me.adminSetup === "TWO_FACTOR"} soleAdmin={!!me.soleAdmin} loading={<FullPageSpinner />} failed={gateFailed}
                      onDone={() => { setSetupDone(true); setSetupOpen(false); }} />
    );
  }
  return <>{children}{me.welcomePending && <WelcomeDialog me={me} />}</>;
}
/**
 * What a members' page becomes once the session ended: nothing of it (its data is gone too). LT-4 (#1684): the banner
 * above says it with its Log in, once, not again here (TO REVIEW). F1436-2: if focus was on the page when it went, it
 * moves to the banner's Log in, so Tab doesn't start over from the top of the document.
 */
function EndedLine() {
  useEffect(() => {
    if (!focusWasInMainAtEnd()) return;
    const frame = requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-session-login]")?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  return <div aria-hidden="true" className="py-16" />;
}
