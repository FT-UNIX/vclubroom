import { useQueryClient } from "@tanstack/react-query";
import { DownloadIcon, LifeBuoyIcon, LogOutIcon, SettingsIcon, ShieldIcon, UserIcon } from "lucide-react";
import { useState } from "react";
import { useLocation, useNavigate } from "@/shared/navigation";
import { toast } from "sonner";
import { CustomStatusDialog, MyPresenceBadge, StatusMenuItems, useMyPresence } from "@/features/presence";
import { promptInstall, useCanInstall } from "@/shared/lib/installPrompt";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { HIT_AREA_44 } from "@/shared/ui/hitArea";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { logout } from "./logout";
import type { Me } from "./useMe";

/** Avatar in the top bar: My profile, Settings, Help & feedback, Admin console (admins only), Install app (when offered), Log out. */
export function UserMenu({ me }: { me: Me }) {
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const name = me.displayName || me.login || "Me";
  const [editingStatus, setEditingStatus] = useState(false);
  const canInstall = useCanInstall();                  // E42-S05: only when the browser offers it
  const presence = useMyPresence();                     // E44-S01: my status on my avatar

  async function onLogout() {
    try {
      await logout();
    } catch {
      toast.error("Logout failed. Please try again.");
      return;
    }
    queryClient.clear();                     // nothing cached for this user survives
    queryClient.setQueryData(["me"], null);  // the top bar switches to "Log in" immediately
    navigate("/", { replace: true });
  }

  return (
    <>
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Account menu, ${presence.label}`}
        // the avatar is the visible target; on touch its hit area is 44 px (E57-S04), centred on it
        className={`rounded-full outline-none focus-visible:ring-3 focus-visible:ring-ring/50 ${HIT_AREA_44}`}
      >
        {/* badges (presence, E44-S01) belong to the avatar: they're placed inside this span, not on the 44 px box */}
        <span className="relative inline-flex">
          <ClubAvatar name={name} url={me.avatarUrl} />
          <MyPresenceBadge className="absolute -right-0.5 -bottom-0.5 size-3" />
        </span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel>
            <span className="block text-sm text-foreground">{name}</span>
            <span className="block">{me.login}</span>
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <StatusMenuItems onEditCustomStatus={() => setEditingStatus(true)} />
        <DropdownMenuSeparator />
        {me.login && (
          <DropdownMenuItem onClick={() => navigate(`/u/${encodeURIComponent(me.login ?? "")}`)}>
            <UserIcon /> My profile
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onClick={() => navigate("/settings")}>
          <SettingsIcon /> Settings
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => navigate(`/support/new?from=${encodeURIComponent(location.pathname + location.search)}`)}>
          <LifeBuoyIcon /> Help & feedback
        </DropdownMenuItem>
        {me.admin && (
          <DropdownMenuItem onClick={() => navigate("/admin")}>
            <ShieldIcon /> Admin console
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
    </>
  );
}
