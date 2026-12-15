import { useState } from "react";
import { toast } from "sonner";
import { useLocation } from "@/shared/navigation";
import { sessionEndReason, useSessionEnded } from "@/shared/lib/sessionEnded";
import { hasUnsaved, keepUnsavedForLogin } from "@/shared/lib/unsaved";
import { Button } from "@/shared/ui/button";
import { useMe } from "./useMe";

/**
 * EF-1 (#1221): "Your session ended. Log in again to carry on." at the top, while the page stays as it was and usable,
 * so nothing typed is lost (chat drafts are kept for the same person anyway, U-142 A). Log in is their move: a full
 * load of the Log in page with the reason and the way back here, so nothing of the ended session stays in memory.
 * EF-1c (#1582): with a form changed on the page, Log in opens in a new tab instead and this page stays; once the same
 * person has logged in there, this tab carries on (followSessionAcrossTabs). If the browser won't open one, what can be
 * kept is kept for the full load (shared/lib/unsaved). A new tab closed without logging in changes nothing.
 */
export function SessionEndedBanner() {
  const ended = useSessionEnded();
  const location = useLocation();
  const { data: me } = useMe();
  const [inNewTab, setInNewTab] = useState(false);
  if (!ended) return null;
  const why = sessionEndReason() === "update" ? "update" : "1";
  const logIn = () => {
    toast.dismiss();
    if (hasUnsaved()) {
      // P1582-1: the installed app has no tabs: a new one would be another browser, with its own cookies, so the app
      // would stay logged out; it keeps the forms and does the full load instead
      const tab = installedApp() ? null : window.open(`/login?ended=${why}&popup=1`, "_blank");
      if (tab) { setInNewTab(true); return; }
      keepUnsavedForLogin(me?.id);                                   // blocked: kept for the full load, for this person
    }
    const back = encodeURIComponent(location.pathname + location.search + location.hash);   // F351-3: the place on the page too
    window.location.assign(`/login?ended=${why}&returnTo=${back}`);   // RD-2
  };
  return (
    <div role="alert" className="sticky top-[var(--header-offset)] z-30 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 border-b bg-amber-100 px-4 py-2 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-50">
      {/* SWW-3 (#1611): the same words the Log in page will say; EF-1c (#1582): Log in opened in a new tab */}
      <p className="font-medium">
        {inNewTab ? "Log in in the new tab, then come back. What you typed stays here."
          : sessionEndReason() === "update" ? "We've updated Clubroom. Log in again to carry on." : "Your session ended. Log in again to carry on."}
      </p>
      <Button size="sm" onClick={logIn}>Log in</Button>
    </div>
  );
}

/** The Home Screen app (standalone display), where window.open leaves the app for the browser. */
function installedApp(): boolean {
  return (typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches)
    || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}
