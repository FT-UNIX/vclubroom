import { toast } from "sonner";
import { useLocation } from "@/shared/navigation";
import { sessionEndReason, useSessionEnded } from "@/shared/lib/sessionEnded";
import { Button } from "@/shared/ui/button";

/**
 * EF-1 (#1221): "Your session ended. Log in again to carry on." at the top, while the page stays as it was and usable,
 * so nothing typed is lost (chat drafts are kept for the same person anyway, U-142 A). Log in is their move: a full
 * load of the Log in page with the reason and the way back here, so nothing of the ended session stays in memory.
 */
export function SessionEndedBanner() {
  const ended = useSessionEnded();
  const location = useLocation();
  if (!ended) return null;
  const logIn = () => {
    toast.dismiss();
    const back = encodeURIComponent(location.pathname + location.search + location.hash);   // F351-3: the place on the page too
    window.location.assign(`/login?ended=${sessionEndReason() === "update" ? "update" : "1"}&returnTo=${back}`);   // RD-2
  };
  return (
    <div role="alert" className="sticky top-[var(--header-offset)] z-30 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 border-b bg-amber-100 px-4 py-2 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-50">
      {/* SWW-3 (#1611): the same words the Log in page will say */}
      <p className="font-medium">{sessionEndReason() === "update" ? "We've updated Clubroom. Log in again to carry on." : "Your session ended. Log in again to carry on."}</p>
      <Button size="sm" onClick={logIn}>Log in</Button>
    </div>
  );
}
