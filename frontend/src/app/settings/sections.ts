import {
  BellIcon, CalendarDaysIcon, CodeXmlIcon, LockIcon, type LucideIcon, PlugIcon, ShieldIcon, SunMoonIcon, UserIcon,
} from "lucide-react";

/** The eight Settings pages (E34-S05, U-09), grouped as the index shows them. */
export const SECTIONS: { group: string; items: { path: string; title: string; about: string; icon: LucideIcon;
  /** The page's own heading and tab title, when the rail's short word isn't enough (R7B-4, #1465). */
  heading?: string }[] }[] = [
  {
    group: "You",
    items: [
      { path: "profile", title: "Profile", about: "Bio, banner, accent colour, links", icon: UserIcon },
      { path: "privacy", title: "Privacy", about: "Activity, who can message you, blocked people", icon: ShieldIcon },
    ],
  },
  {
    group: "App",
    items: [
      { path: "notifications", title: "Notifications", heading: "Notification settings", about: "In app and email, by area", icon: BellIcon },
      { path: "appearance", title: "Appearance", about: "Theme and emoji", icon: SunMoonIcon },
      { path: "security", title: "Account and security", about: "How you log in, two-factor login, password", icon: LockIcon },
    ],
  },
  {
    group: "Connections",
    items: [
      { path: "calendar", title: "Calendar", about: "Your events in your calendar app", icon: CalendarDaysIcon },
      { path: "apps", title: "Connected apps", about: "Apps that can use your account", icon: PlugIcon },
      { path: "developer", title: "Developer", about: "Tokens and your own apps", icon: CodeXmlIcon },
    ],
  },
];

/** PW-1 (#1613): a section's title, "Settings › Account and security", the same in the SPA and the Next app. */
export function sectionTitle(path: string): string {
  const item = SECTIONS.flatMap((group) => group.items).find((i) => i.path === path);
  return item ? `Settings › ${item.heading ?? item.title}` : "Settings";   // rtl-ok: our own section titles, not a name
}

/** Where the old one-page anchors (/settings#tokens, still in older notifications and emails) live now. */
export const OLD_ANCHORS: Record<string, string> = {
  profile: "/settings/profile",
  friends: "/people/requests",                                   // E59-S04: friends live on People now
  messaging: "/settings/privacy#messaging",
  blocked: "/settings/privacy#blocked",
  theme: "/settings/appearance",
  notifications: "/settings/notifications",
  calendar: "/settings/calendar",
  "authorized-apps": "/settings/apps",
  tokens: "/settings/developer#tokens",
  apps: "/settings/developer#apps",
  security: "/settings/security",
  password: "/settings/security#password",
};
