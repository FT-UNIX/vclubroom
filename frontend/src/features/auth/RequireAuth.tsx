import { lazy, type ReactNode, Suspense, useState } from "react";
import { Navigate, useLocation } from "@/shared/navigation";
import { FullPageSpinner } from "@/shared/ui/FullPageSpinner";
import { ServerAway } from "./ServerAway";
import { useWhoAmI } from "./useMe";
import { endedByUpdateOnArrival } from "@/shared/lib/sessionEnded";

// E21-S02: shown once or never (a first login, a reset password, an admin's two-factor setup), so they load when needed
const AdminSetupGate = lazy(() => import("./AdminSetupGate").then((m) => ({ default: m.AdminSetupGate })));
const WelcomeDialog = lazy(() => import("./WelcomeDialog").then((m) => ({ default: m.WelcomeDialog })));
const ChooseNewPasswordGate = lazy(() => import("./ChooseNewPasswordGate").then((m) => ({ default: m.ChooseNewPasswordGate })));

/**
 * Logged-out visitors go to /login?returnTo=<this page> and come back here after logging in. An administrator
 * without a second factor sees only its setup (E23-S03).
 */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { me, state } = useWhoAmI();
  const location = useLocation();
  // Sticky: a refetch of "me" (window focus, live reconnect) right after the setup must not take the recovery codes
  // off screen before they're saved. The gate closes when its panel says they are.
  const [setupOpen, setSetupOpen] = useState(false);
  // Once they've saved the codes, "me" still says the setup is needed until its refetch lands: that stale answer
  // mustn't open the gate again (it stayed open until a reload, e.g. on an app's consent page).
  const [setupDone, setSetupDone] = useState(false);
  if (me?.twoFactorSetupRequired && !setupOpen && !setupDone) setSetupOpen(true);
  if (state === "loading") return <FullPageSpinner />;
  if (state === "unknown") return <ServerAway />;          // EF-1 (#1136): no answer is not "logged out"
  if (!me) {
    const returnTo = encodeURIComponent(location.pathname + location.search + location.hash);   // F351-3, LO-1: the #hash too (#tokens survives)
    // SWW-2 (#1611): a login the 1.5.0 cut ended says so on Log in, also on a fresh visit
    return <Navigate to={`/login?${endedByUpdateOnArrival() ? "ended=update&" : ""}returnTo=${returnTo}`} replace />;
  }
  if (me.passwordChangeRequired) return <Suspense fallback={<FullPageSpinner />}><ChooseNewPasswordGate me={me} /></Suspense>;   // E37-S06
  if (setupOpen) {
    return <Suspense fallback={<FullPageSpinner />}><AdminSetupGate onDone={() => { setSetupDone(true); setSetupOpen(false); }} /></Suspense>;
  }
  return <>{children}{me.welcomePending && <Suspense fallback={null}><WelcomeDialog me={me} /></Suspense>}</>;
}