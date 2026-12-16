import { RefreshCwIcon } from "lucide-react";
import { BANNER_RANK, StatusBanner } from "@/shared/ui/AppBanner";
import { Button } from "@/shared/ui/button";
import { useOnline } from "@/shared/lib/useOnline";
import { OfflinePage } from "@/shared/ui/OfflinePage";
import { useWhoAmI } from "./useMe";

/**
 * EF-1 (#1136): the server didn't say who we are (a deploy, a 502, no network) and this tab knew nobody yet. Never sends
 * anyone to Log in or the visitors' page; it keeps asking by itself.
 */
export function ServerAway() {
  const { retry, updating } = useWhoAmI();
  const online = useOnline();
  // WG-12 (#1748): "updating" only when the server says so (a 503); offline in OfflinePage's words; anything else is trouble
  if (!online) return <OfflinePage onRetry={retry} />;
  return (
    <div role="status" className="mx-auto flex max-w-md flex-col items-center gap-3 py-16 text-center">
      <h1 className="text-xl font-bold">{updating ? "Clubroom is updating" : "Clubroom is having trouble"}</h1>
      <p className="text-muted-foreground">{updating ? "Back in a minute. " : ""}This page keeps trying by itself.</p>
      <Button variant="outline" onClick={retry}><RefreshCwIcon aria-hidden="true" /> Try again</Button>
      {/* F432-3 (EF-4): someone waiting a long time can check; a full load, since the app may be the thing updating */}
      <a href="/status" className="text-link text-sm underline underline-offset-4">See Clubroom's status</a>
    </div>
  );
}

/** EF-1: in the top bar while the server is away and the tab keeps its last known person. */
export function TroubleBar() {
  const { trouble, updating, me } = useWhoAmI();
  return (
    // HP-1: one of the app banners, under the top bar, when nothing higher is showing. WG-4 (#1748): its region is
    // always there, so the words are read when they come
    <StatusBanner rank={BANNER_RANK.trouble} wants={trouble && !!me} className="border-b bg-muted py-1 text-center text-xs text-muted-foreground">
      {/* F432-2 (#1136) */}
      {updating ? "Clubroom is updating. Trying again…" : "Clubroom is having trouble. Trying again…"}
    </StatusBanner>
  );
}
