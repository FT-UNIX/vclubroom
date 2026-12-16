import { useQueryClient } from "@tanstack/react-query";
import { useHelpWaiting } from "@/features/support";
import { DownloadIcon, LifeBuoyIcon, LogOutIcon, SettingsIcon, ShieldIcon, UserIcon } from "lucide-react";
import { useState } from "react";
import { Link } from "@/shared/navigation";
import { BusyDateDialog, CustomStatusDialog, StatusMenuItems, useMyPresence } from "@/features/presence";
import { promptInstall, useCanInstall } from "@/shared/lib/installPrompt";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu-real";   // already loaded on demand (#718): no second step
import { logout } from "./logout";
import { showLogoutFailed } from "./logoutFailed";
import { endSessionHere } from "./sessionEnd";
import type { Me } from "./useMe";
import { ACCOUNT_TRIGGER_CLASS, AccountAvatar } from "./UserMenu";
import { LogoutChoice } from "./LogoutChoice";
import { useMediaQuery } from "@/shared/lib/useMediaQuery";
import { confirmed } from "@/shared/lib/confirmIdentity";
import { ConfirmCancelled } from "@/shared/api/errors";
import { toastError } from "@/shared/ui/toastError";
import { api } from "@/shared/api/client";
import { hasPushHere } from "@/shared/lib/forgetPushDevice";

/**
 * Avatar in the top bar: My profile, Settings, Help & feedback, Admin (admins only), Install app (when offered), Log out.
 * Loaded on first use (UserMenu.tsx, E43-S03b); `defaultOpen` opens it at once when that use was a click.
 */
export function UserMenuContent({ me, defaultOpen }: { me: Me; defaultOpen?: boolean }) {
  const helpWaiting = useHelpWaiting();
  const queryClient = useQueryClient();
  const name = me.displayName || me.login || "Me";
  const [editingStatus, setEditingStatus] = useState(false);
  const [choosingBusyDate, setChoosingBusyDate] = useState(false);
  const canInstall = useCanInstall();                  // E42-S05: only when the browser offers it
  const presence = useMyPresence();                     // E44-S01: my status on my avatar

  async function logOutHere() {
    setLoggingOut(true);
    try {
      await logout();
    } catch {
      setLoggingOut(false);
      setChoosing(false);
      showLogoutFailed();                    // SD-3: a banner that stays, not a toast
      return;
    }
    queryClient.clear();                     // nothing cached for this user survives
    endSessionHere(me.provider !== "LOCAL" || !!me.fortyTwoLogin);   // every tab, then a full load of Log in
  }

  // SD-1 (#1188, UXM-26): phones always ask; from 1024 px only when other devices are logged in
  const phone = !useMediaQuery("(min-width: 64rem)");
  const [choosing, setChoosing] = useState(false);
  const [others, setOthers] = useState(0);
  const [pushHere, setPushHere] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  async function onLogout() {
    // LC-2: at most about 1 s to count the other devices, so the tap never looks dead; not countable: none known
    const sessions = await Promise.race([
      api.GET("/api/me/sessions").then((r) => r.data ?? [], () => []),
      new Promise<[]>((resolve) => setTimeout(() => resolve([]), 1000)),
    ]);
    const count = sessions.filter((session) => !session.current).length;
    setOthers(count);
    if (phone) setPushHere(await hasPushHere());
    if (phone || count > 0) setChoosing(true);
    else void logOutHere();
  }
  // LC-1: the menu item that opened it is gone, so focus goes back to the account menu's button (F378-5)
  function closeChoice() {
    setChoosing(false);
    window.setTimeout(() => document.querySelector<HTMLElement>("[data-account-menu]")?.focus(), 0);
  }
  async function logOutEverywhere() {
    setLoggingOut(true);
    try {
      // SD-2: logging out the other devices asks to confirm it's you when the last proof is old
      await confirmed(async () => (await api.POST("/api/me/sessions/log-out-others")).data, { form: "log-out-everywhere", action: "Log out everywhere" });
    } catch (error) {
      setLoggingOut(false);
      if (!(error instanceof ConfirmCancelled)) toastError(error, "log out the other devices");
      return;
    }
    await logOutHere();
  }

  return (
    <>
    <LogoutChoice open={choosing} phone={phone} others={others} pushHere={pushHere} busy={loggingOut} onClose={closeChoice}
                  onLogOut={() => void logOutHere()} onEverywhere={() => void logOutEverywhere()} />
    <DropdownMenu defaultOpen={defaultOpen}>
      <DropdownMenuTrigger
        data-account-menu=""                    // F378-5: where focus goes back when a dialog opened from the menu closes
        aria-label={`Account menu, ${"name" in presence ? presence.name : presence.label}`}
        // the avatar is the visible target; on touch its hit area is 44 px (E57-S04), centred on it
        className={ACCOUNT_TRIGGER_CLASS}
      >
        <AccountAvatar me={me} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel>
            <span className="block text-sm text-foreground">{name}</span>
            <span className="block">{me.login}</span>
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <StatusMenuItems onEditCustomStatus={() => setEditingStatus(true)} onChooseBusyDate={() => setChoosingBusyDate(true)} admin={!!me.admin} />
        <DropdownMenuSeparator />
        {me.login && (
          // IV10-1 (#1386): the items that go somewhere are links
          <DropdownMenuItem render={<Link to={`/u/${encodeURIComponent(me.login ?? "")}`} />}>
            <UserIcon /> My profile
          </DropdownMenuItem>
        )}
        <DropdownMenuItem render={<Link to="/settings" />}>
          <SettingsIcon /> Settings
        </DropdownMenuItem>
        {/* RQ-1 (#1464, HR-1): the hub, whose common questions answer most things before a request; a dot when one waits */}
        <DropdownMenuItem render={<Link to="/support" />} aria-label={helpWaiting ? "Help & feedback, new answer" : undefined}>
          <LifeBuoyIcon /> Help & feedback
          {helpWaiting && <span aria-hidden="true" className="ml-auto size-2 rounded-full bg-primary forced-colors:bg-[CanvasText]" />}
        </DropdownMenuItem>
        {me.admin && (
          <DropdownMenuItem render={<Link to="/admin" />}>
            <ShieldIcon /> Admin
          </DropdownMenuItem>
        )}
        {canInstall && (
          <DropdownMenuItem onClick={() => void promptInstall()}>
            <DownloadIcon /> Install app
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onClick={onLogout}>
          <LogOutIcon /> Log out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    <CustomStatusDialog open={editingStatus} onClose={() => setEditingStatus(false)} />
    {/* F378-5: the menu item that opened it is gone, so focus goes back to the account menu's button */}
    {choosingBusyDate && <BusyDateDialog open onClose={() => {
      setChoosingBusyDate(false);
      window.setTimeout(() => document.querySelector<HTMLElement>("[data-account-menu]")?.focus(), 0);
    }} />}
    </>
  );
}
