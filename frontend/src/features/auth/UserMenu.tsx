import { MyPresenceBadge, useMyPresence } from "@/features/presence";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { DeferredMenu } from "@/shared/ui/deferredMenu";
import { HIT_AREA_44 } from "@/shared/ui/hitArea";
import type { Me } from "./useMe";

const load = () => import("./UserMenuContent");

/** The avatar's look, shared with the menu's own trigger (UserMenuContent.tsx). */
export const ACCOUNT_TRIGGER_CLASS = `rounded-full outline-hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring ${HIT_AREA_44}`;

/** The avatar with its presence badge (E44-S01): the badges belong to the avatar, inside this span, not the 44 px box. */
export function AccountAvatar({ me }: { me: Me }) {
  return (
    <span className="relative inline-flex">
      {/* #1816: the initials are a picture of the person here, never part of the button's name */}
      <ClubAvatar name={me.displayName || me.login || "Me"} url={me.avatarUrl} decorativeInitials />
      <MyPresenceBadge className="absolute -right-0.5 -bottom-0.5 size-3" />
    </span>
  );
}

/** The avatar in the top bar; its menu (UserMenuContent.tsx) loads on first use (E43-S03b). */
export function UserMenu({ me }: { me: Me }) {
  const presence = useMyPresence();
  return (
    <DeferredMenu
      load={load}
      menu={(m, open) => <m.UserMenuContent me={me} defaultOpen={open} />}
      trigger={(props) => (
        <button {...props} data-account-menu="" aria-label={`Account menu, ${"name" in presence ? presence.name : presence.label}`} className={ACCOUNT_TRIGGER_CLASS}>
          <AccountAvatar me={me} />
        </button>
      )}
    />
  );
}
