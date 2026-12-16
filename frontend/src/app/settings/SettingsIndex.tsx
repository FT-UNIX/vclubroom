import { ChevronRightIcon } from "lucide-react";
import { Link, Navigate, useLocation } from "@/shared/navigation";
import { useMe, useTwoFactorStatus } from "@/features/auth";
import { useThemeStore } from "@/shared/lib/theme";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { PageHeader } from "@/shared/ui/PageHeader";
import { OLD_ANCHORS, SECTIONS } from "./sections";

const THEME = { light: "Light theme", dark: "Dark theme", system: "Follows your device" } as const;

/** /settings: the list of pages, each row saying how things stand now (U-09). Old #anchors go to their page. */
export function SettingsIndex() {
  const { hash } = useLocation();
  const { data: me } = useMe();
  const preference = useThemeStore((s) => s.preference);
  const { data: twoFactor } = useTwoFactorStatus();
  const target = hash ? OLD_ANCHORS[hash.slice(1)] : undefined;
  if (target) return <Navigate to={target} replace />;

  const now: Record<string, string | undefined> = {
    appearance: THEME[preference],
    security: twoFactor?.available ? (twoFactor.enabled ? "Two-factor login is on" : "Two-factor login is off") : undefined,
  };
  const name = me?.displayName || me?.login || "Me";

  return (
    <div className="max-w-2xl">
      <PageHeader title="Settings" />
      <Link to="/settings/profile" className="mb-6 flex items-center gap-3 rounded-xl border bg-card p-4 hover:bg-muted">
        {/* VS-8 (#1758): at large text below lg the name gets the width, so no word is broken */}
        <span className="[&>[data-slot=avatar]]:size-12 max-lg:large-text:hidden"><ClubAvatar name={name} url={me?.avatarUrl} size="lg" /></span>
        <span className="min-w-0 flex-1">
          <span className="block font-bold">{name}</span>
          <span className="block font-mono text-xs text-muted-foreground">@{me?.login} · edit profile</span>{/* rtl-ok: a login, ASCII only */}
        </span>
        <ChevronRightIcon aria-hidden="true" className="size-5 text-muted-foreground" />
      </Link>
      {SECTIONS.map(({ group, items }) => (
        <section key={group} aria-label={group} className="mb-6">
          <h2 className="mb-1 font-mono text-xs font-normal text-muted-foreground">{group.toLowerCase()}</h2>
          <ul className="divide-y">
            {items.map(({ path, title, about, icon: Icon }) => (
              <li key={path}>
                <Link to={`/settings/${path}`} className="flex min-h-14 items-center gap-3 py-2 outline-hidden hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">
                  <span className="grid size-9 shrink-0 place-items-center rounded-md bg-muted"><Icon aria-hidden="true" className="size-5" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold">{title}</span>
                    <span className="block text-[0.8125rem] text-muted-foreground">{now[path] ?? about}</span>
                  </span>
                  <ChevronRightIcon aria-hidden="true" className="size-5 text-muted-foreground" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
