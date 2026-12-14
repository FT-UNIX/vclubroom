import { useQueryClient } from "@tanstack/react-query";
import { DownloadIcon, LifeBuoyIcon, LogOutIcon, SettingsIcon, ShieldIcon, UserIcon } from "lucide-react";
import { useState } from "react";
import { useLocation, useNavigate } from "@/shared/navigation";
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
import { pageForReport } from "@/shared/lib/pageForReport";

/**
 * Avatar in the top bar: My profile, Settings, Help & feedback, Admin (admins only), Install app (when offered), Log out.
 * Loaded on first use (UserMenu.tsx, E43-S03b); `defaultOpen` opens it at once when that use was a click.
 */
export function UserMenuContent({ me, defaultOpen }: { me: Me; defaultOpen?: boolean }) {
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const name = me.displayName || me.login || "Me";
  const [editingStatus, setEditingStatus] = useState(false);
  const [choosingBusyDate, setChoosingBusyDate] = useState(false);
  const canInstall = useCanInstall();                  // E42-S05: only when the browser offers it
  const presence = useMyPresence();                     // E44-S01: my status on my avatar

  async function onLogout() {
    try {
      await logout();
    } catch {
      showLogoutFailed();                    // SD-3: a banner that stays, not a toast
      return;
    }
    queryClient.clear();                     // nothing cached for this user survives
    endSessionHere(me.provider !== "LOCAL" || !!me.fortyTwoLogin);   // every tab, then a full load of Log in
  }

  return (
    <>
    <DropdownMenu defaultOpen={defaultOpen}>
      <DropdownMenuTrigger
        data-account-menu=""                    // F378-5: where focus goes back when a dialog opened from the menu closes
        aria-label={`Account menu, ${presence.label}`}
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
          <DropdownMenuItem onClick={() => navigate(`/u/${encodeURIComponent(me.login ?? "")}`)}>
            <UserIcon /> My profile
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onClick={() => navigate("/settings")}>
          <SettingsIcon /> Settings
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => navigate(`/support/new?from=${encodeURIComponent(pageForReport(location.pathname, location.search))}`)}>
          <LifeBuoyIcon /> Help & feedback
        </DropdownMenuItem>
        {me.admin && (
          <DropdownMenuItem onClick={() => navigate("/admin")}>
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
