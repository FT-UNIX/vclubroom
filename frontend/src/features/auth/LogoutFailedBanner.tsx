import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/shared/ui/button";
import { logout } from "./logout";
import { endSessionHere } from "./sessionEnd";
import { useMe } from "./useMe";
import { hideLogoutFailed } from "./logoutFailed";

/**
 * SD-3 (#1188): a failed logout must not pass unnoticed on a borrowed device, so it's a banner that stays, with Try
 * again, not a toast that fades. Mounted by the shell, above the page.
 */
export function LogoutFailedBannerView() {
  const queryClient = useQueryClient();
  const { data: me } = useMe();
  const [busy, setBusy] = useState(false);

  async function retry() {
    setBusy(true);
    try {
      await logout();
    } catch {
      setBusy(false);
      return;
    }
    hideLogoutFailed();
    queryClient.clear();
    endSessionHere(!!me && (me.provider !== "LOCAL" || !!me.fortyTwoLogin));
  }

  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-destructive/40 bg-destructive/10 px-4 py-2 text-sm">
      <p className="min-w-0 flex-1">
        <span className="font-semibold">We couldn't log you out.</span> Try again.
      </p>
      <Button size="sm" aria-disabled={busy || undefined} onClick={() => { if (!busy) void retry(); }}>
        {busy ? "Logging out…" : "Try again"}
      </Button>
      <Button size="sm" variant="ghost" onClick={hideLogoutFailed}>Close</Button>
    </div>
  );
}
