/** The API's areas, as the backend has them (shared.security.ApiArea): one read and one write scope each. */
export const AREAS = [
  { id: "profile", label: "Profile", description: "Your profile, and the people directory" },
  { id: "clubs", label: "Clubs", description: "Spaces, channels, members, roles and invitations" },
  { id: "forum", label: "Forum", description: "Posts, comments and reactions" },
  { id: "chat", label: "Chat", description: "Chat messages" },
  { id: "events", label: "Events", description: "Events, RSVPs and calendars" },
  { id: "notifications", label: "Notifications", description: "Notifications and their preferences" },
  { id: "support", label: "Support", description: "Help requests" },
  { id: "media", label: "Uploads", description: "Pictures and files you've uploaded" },
] as const;

/**
 * Sign-in scopes, with no access to the API: any app's "openid" (E31-S01), and first-party platforms' own (E28-S03),
 * which tell them more.
 */
const FIRST_PARTY: Record<string, { area: string; description: string; access: string }> = {
  openid: {
    area: "Log in with Clubroom",
    access: "know who you are",
    description: "Your account ID, Clubroom name and name, and how you logged in. Nothing in your clubs or messages.",
  },
  "clubs:roles": {
    area: "Your clubs",
    access: "know your roles",
    description: "Which clubs you're in, whether you own them, and your roles and permissions in each. Nothing posted in them.",
  },
  "platform:identity": {
    area: "42 identity",
    access: "know if you're a 42 student, and see your 42 login",
    description: "Whether your account is linked to 42 and active there, your 42 login (even if it's hidden on your profile) and your account status.",
  },
  "uc-os:connect": {
    area: "Log in with Clubroom",
    access: "know who you are",
    description: "Your account ID, Clubroom name and status, whether it's linked to 42, and how you logged in. Nothing in your clubs or messages.",
  },
};

/** Active (not expired) tokens per person (backend AccessTokenService.MAX_ACTIVE). */
export const MAX_ACTIVE_TOKENS = 5;

export const EXPIRY_CHOICES = [
  { id: "7", label: "7 days" },
  { id: "30", label: "30 days" },
  { id: "60", label: "60 days" },
  { id: "90", label: "90 days" },
  { id: "365", label: "1 year" },
  { id: "date", label: "A date" },
  { id: "never", label: "Never" },
] as const;

export type ExpiryChoice = (typeof EXPIRY_CHOICES)[number]["id"];

/** When a token made now expires: a number of days, the end of a chosen day (local time), or never (null). */
export function expiresAt(choice: ExpiryChoice, date: string, now = new Date()): string | null {
  if (choice === "never") return null;
  if (choice === "date") return new Date(`${date}T23:59:59`).toISOString();
  return new Date(now.getTime() + Number(choice) * 24 * 60 * 60 * 1000).toISOString();
}

/** "Forum: read, write · Profile: read", in the areas' order, then first-party sign-in ("Log in with Clubroom: know who you are"). */
export function describeScopes(scopes: readonly string[]): string {
  return [
    ...AREAS.flatMap((area) => {
      const kinds = ["read", "write"].filter((kind) => scopes.includes(`${area.id}:${kind}`));
      return kinds.length ? [`${area.label}: ${kinds.join(", ")}`] : [];
    }),
    ...Object.entries(FIRST_PARTY).filter(([id]) => !(id === "openid" && (scopes.includes("uc-os:connect") || scopes.includes("platform:identity")))).filter(([id]) => scopes.includes(id)).map(([, about]) => `${about.area}: ${about.access}`),
  ].join(" · ");
}

/**
 * U-23: the consent screen's one plain line per scope (Discord's pattern), also used in Connected apps. The 42 login is
 * shown inline, so people see exactly what they share.
 */
export function consentLine(scope: string, fortyTwoLogin?: string | null): string | null {
  if (scope === "platform:identity" || scope === "uc-os:connect") {
    return fortyTwoLogin ? `Know if you're a 42 student, and see your 42 login (${fortyTwoLogin})` : "Know if you're a 42 student";
  }
  return otherLine(scope);
}

/** The same line, with the 42 login set in mono so it reads as a value (design review). */
export function ConsentLine({ scope, fortyTwoLogin }: { scope: string; fortyTwoLogin?: string | null }) {
  if ((scope === "platform:identity" || scope === "uc-os:connect") && fortyTwoLogin) {
    return <>Know if you're a 42 student, and see your 42 login (<span className="font-mono">{fortyTwoLogin}</span>)</>;
  }
  return <>{consentLine(scope, fortyTwoLogin)}</>;
}

function otherLine(scope: string): string | null {
  if (scope === "openid") return "Know who you are: your Clubroom name and display name";
  if (scope === "clubs:roles") return "See which clubs you're in and your roles in them";
  const about = describeScope(scope);
  if (!about) return null;
  return about.access === "read" ? `Read your ${about.area.toLowerCase()}` : `Create, change and delete your ${about.area.toLowerCase()}`;
}

/** "forum:write" → its area and what it allows, for the consent page and authorized apps (E20-S05). */
export function describeScope(scope: string): { area: string; description: string; access: string } | null {
  if (FIRST_PARTY[scope]) return FIRST_PARTY[scope];
  const [id, kind] = scope.split(":");
  const area = AREAS.find((a) => a.id === id);
  if (!area || (kind !== "read" && kind !== "write")) return null;
  return { area: area.label, description: area.description, access: kind === "read" ? "read" : "create, change and delete" };
}
