import { useLocation } from "@/shared/navigation";
import { sessionEndReason, useSessionEnded } from "@/shared/lib/sessionEnded";
import { Button } from "@/shared/ui/button";
import { logInAgain } from "./logInAgain";

/**
 * EF-1 (#1221): "Your session ended. Log in again to carry on." at the top, on every page. Log in is their move: a
 * full load of the Log in page with the reason and the way back here. A members' page shows only the way back in
 * (U-293 A, RequireAuth); drafts are kept for the same person (U-142 A, U-190 B).
 */
export function SessionEndedBanner() {
  const ended = useSessionEnded();
  const location = useLocation();
  if (!ended) return null;
  return (
    <div role="alert" className="sticky top-[var(--header-offset)] z-30 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 border-b bg-amber-100 px-4 py-2 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-50">
      {/* SWW-3 (#1611): the same words the Log in page will say */}
      <p className="font-medium">{sessionEndReason() === "update" ? "We've updated Clubroom. Log in again to carry on." : "Your session ended. Log in again to carry on."}</p>
      <Button size="sm" onClick={() => logInAgain(location)}>Log in</Button>
    </div>
  );
}
