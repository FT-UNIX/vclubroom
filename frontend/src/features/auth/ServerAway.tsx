import { RefreshCwIcon } from "lucide-react";
import { AppBanner, BANNER_RANK } from "@/shared/ui/AppBanner";
import { Button } from "@/shared/ui/button";
import { useWhoAmI } from "./useMe";

/**
 * EF-1 (#1136): the server didn't say who we are (a deploy, a 502, no network) and this tab knew nobody yet. Never sends
 * anyone to Log in or the visitors' page; it keeps asking by itself.
 */
export function ServerAway() {
  const { retry } = useWhoAmI();
  return (
    <div role="status" className="mx-auto flex max-w-md flex-col items-center gap-3 py-16 text-center">
      <h1 className="text-xl font-bold">Clubroom is updating</h1>
      <p className="text-muted-foreground">Back in a minute. This page keeps trying by itself.</p>
      <Button variant="outline" onClick={retry}><RefreshCwIcon aria-hidden="true" /> Try again</Button>
      {/* F432-3 (EF-4): someone waiting a long time can check; a full load, since the app may be the thing updating */}
      <a href="/status" className="text-link text-sm underline underline-offset-4">See Clubroom's status</a>
    </div>
  );
}

/** EF-1: in the top bar while the server is away and the tab keeps its last known person. */
export function TroubleBar() {
  const { trouble, updating, me } = useWhoAmI();
  if (!trouble || !me) return null;
  return (
    // HP-1: one of the app banners, under the top bar, when nothing higher is showing
    <AppBanner rank={BANNER_RANK.trouble}>
      <p role="status" className="border-b bg-muted py-1 text-center text-xs text-muted-foreground">
        {/* F432-2 (#1136) */}
        {updating ? "Clubroom is updating. Trying again…" : "Clubroom is having trouble. Trying again…"}
      </p>
    </AppBanner>
  );
}
