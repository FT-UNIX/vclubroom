import { lazy, type ReactNode, Suspense, useEffect, useRef, useState } from "react";
import { Navigate, useLocation } from "@/shared/navigation";
import { focusWasInMainAtEnd, sessionEndReason, useMembersPage, useSessionEnded } from "@/shared/lib/sessionEnded";
import { Button } from "@/shared/ui/button";
import { FullPageSpinner } from "@/shared/ui/FullPageSpinner";
import { ClubLinkLoggedOut, clubAddressOf } from "./ClubLinkLoggedOut";
import { ServerAway } from "./ServerAway";
import { useWhoAmI } from "./useMe";
import { logInAgain } from "./logInAgain";
import { endedByUpdateOnArrival } from "@/shared/lib/sessionEnded";

// E21-S02: shown once or never (a first login, a reset password, an admin's two-factor setup), so they load when needed
const AdminSetupGate = lazy(() => import("./AdminSetupGate").then((m) => ({ default: m.AdminSetupGate })));
const WelcomeDialog = lazy(() => import("./WelcomeDialog").then((m) => ({ default: m.WelcomeDialog })));
const ChooseNewPasswordGate = lazy(() => import("./ChooseNewPasswordGate").then((m) => ({ default: m.ChooseNewPasswordGate })));
const AdminAccountSetup = lazy(() => import("./AdminAccountSetup").then((m) => ({ default: m.AdminAccountSetup })));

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
  if (ended) return <EndedLine onLogIn={() => logInAgain(location)} />;
  // FR-E1 (#1338): the first admin sets up their account, then two-factor login; a later login resumes where they were
  if (me.adminSetup === "ACCOUNT") return <Suspense fallback={<FullPageSpinner />}><AdminAccountSetup me={me} /></Suspense>;
  if (me.passwordChangeRequired) return <Suspense fallback={<FullPageSpinner />}><ChooseNewPasswordGate me={me} /></Suspense>;   // E37-S06
  if (setupOpen) {
    return (
      <Suspense fallback={<FullPageSpinner />}>
        <AdminSetupGate firstRun={me.adminSetup === "TWO_FACTOR"} soleAdmin={!!me.soleAdmin}
                        onDone={() => { setSetupDone(true); setSetupOpen(false); }} />
      </Suspense>
    );
  }
  return <>{children}{me.welcomePending && <Suspense fallback={null}><WelcomeDialog me={me} /></Suspense>}</>;
}
/**
 * What a members' page becomes once the session ended. F1436-2: if focus was on the page when it went, the line takes
 * it, so Tab reaches Log in next instead of starting over from the top of the document.
 */
function EndedLine({ onLogIn }: { onLogIn: () => void }) {
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (focusWasInMainAtEnd()) line.current?.focus(); }, []);
  return (
    <div className="mx-auto flex max-w-md flex-col items-center gap-4 py-16 text-center">
      {/* design review of #483: the banner's words (EF-1, RD-2), never a second message */}
      <p ref={line} tabIndex={-1} className="outline-hidden">
        {sessionEndReason() === "update" ? "We've updated Clubroom. Log in again to carry on." : "Your session ended. Log in again to carry on."}
      </p>
      <Button onClick={onLogIn}>Log in</Button>
    </div>
  );
}
