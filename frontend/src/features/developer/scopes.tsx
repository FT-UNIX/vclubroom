/**
 * The API's areas, as the backend has them (shared.security.ApiArea): one read and one write scope each. read and write
 * say what each scope lets an app do, in the design's words (#1026, MD-4), the same as ApiArea's in the API docs; note
 * marks a read scope that reaches other people's messages.
 */
export const AREAS = [
  // DE-10 (#1026): what each scope lets an app do, word for word on the consent page and in the token dialog
  { id: "profile", label: "Profile", description: "Your profile, and the people directory",
    read: "See your profile and other people's profiles", write: "Change your profile and status" },
  { id: "clubs", label: "Clubs", description: "Spaces, channels, members, roles and invitations",
    read: "See the clubs you're in, their members, goals, emoji and badges",
    write: "Act in your clubs as you: join and leave clubs, accept ownership invitations, change spaces, members, roles and invitations where you're allowed, and file and decide reports" },
  { id: "forum", label: "Forum", description: "Posts, comments and reactions",
    read: "Read posts and comments in clubs and Community you can see, including other people's",
    write: "Post and comment as you", note: "Includes other people's messages" },
  { id: "chat", label: "Chat", description: "Chat messages",
    read: "Read messages in club channels and Community rooms you can see, including other people's",
    write: "Send messages as you in those channels", note: "Includes other people's messages" },
  { id: "events", label: "Events", description: "Events, answers (Going, Maybe, Can't go) and calendars",   // DT-3 (#1140)
    read: "See events and your RSVPs", write: "Create events you're allowed to, and RSVP as you" },
  { id: "notifications", label: "Notifications", description: "Notifications and their preferences",
    read: "See your notifications and their settings, except Admin and Messages notifications", write: "Mark them read" },
  { id: "support", label: "Support", description: "Help requests",
    read: "See your help requests", write: "Send and reply to help requests as you" },
  { id: "media", label: "Uploads", description: "Pictures and files you've uploaded",
    read: "See pictures and files you uploaded", write: "Upload pictures and files as you" },
] as const satisfies readonly { id: string; label: string; description: string; read: string; write: string; note?: string }[];

/** Said under every consent list: no scope reaches direct messages. */
export const NO_DIRECT_MESSAGES = "Apps can never read your direct messages.";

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

/** #1140: tokens expire, at most a year out, 30 days by default; never "Never". */
export const EXPIRY_CHOICES = [
  { id: "1", label: "1 day" },
  { id: "7", label: "7 days" },
  { id: "30", label: "30 days" },
  { id: "90", label: "90 days" },
  { id: "365", label: "1 year" },
  { id: "date", label: "A date" },
] as const;

/** DC-1 (developer-experience.md:42, P1140-1): what a new token's fields say when something's missing. One set. */
export const TOKEN_FIELD_WORDS = {
  name: "Give the token a name.",
  scopes: "Tick at least one scope.",
  dateTooSoon: "Pick a date from tomorrow on.",
  dateTooLate: "Pick a date within a year.",
} as const;

/** The latest day a token can be made to last to (#1140): a year from today. */
export function lastExpiryDay(now = new Date()): string {
  const day = new Date(now);
  day.setFullYear(day.getFullYear() + 1);
  return day.toISOString().slice(0, 10);
}

export type ExpiryChoice = (typeof EXPIRY_CHOICES)[number]["id"];

/** When a token made now expires: a number of days, or the end of a chosen day (local time). */
export function expiresAt(choice: ExpiryChoice, date: string, now = new Date()): string {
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

/**
 * The same line, with the 42 login set in mono so it reads as a value (design review), and a read scope's note
 * ("Includes other people's messages") under it.
 */
export function ConsentLine({ scope, fortyTwoLogin }: { scope: string; fortyTwoLogin?: string | null }) {
  if ((scope === "platform:identity" || scope === "uc-os:connect") && fortyTwoLogin) {
    return <>Know if you're a 42 student, and see your 42 login (<span className="font-mono">{fortyTwoLogin}</span>)</>;
  }
  const note = scopeNote(scope);
  return <>{consentLine(scope, fortyTwoLogin)}{note && <span className="block text-xs text-muted-foreground">{note}</span>}</>;
}

/** The note on a scope that reaches other people's messages, if any. */
export function scopeNote(scope: string): string | null {
  const [id, kind] = scope.split(":");
  const area: { id: string; note?: string } | undefined = AREAS.find((a) => a.id === id);
  return kind === "read" ? area?.note ?? null : null;
}

function otherLine(scope: string): string | null {
  if (scope === "openid") return "Know who you are: your Clubroom name and name";
  if (scope === "clubs:roles") return "See which clubs you're in and your roles in them";
  const [id, kind] = scope.split(":");
  const area = AREAS.find((a) => a.id === id);
  if (!area || (kind !== "read" && kind !== "write")) return null;
  // DE-10: one line per scope, "{Area}: {what the app can do}" ("Profile: see your profile and other people's profiles")
  const what = area[kind];
  return `${area.label}: ${what.charAt(0).toLowerCase()}${what.slice(1)}`;
}

/** "forum:write" → its area and what it allows, for the consent page and authorized apps (E20-S05). */
export function describeScope(scope: string): { area: string; description: string; access: string } | null {
  if (FIRST_PARTY[scope]) return FIRST_PARTY[scope];
  const [id, kind] = scope.split(":");
  const area = AREAS.find((a) => a.id === id);
  if (!area || (kind !== "read" && kind !== "write")) return null;
  return { area: area.label, description: area.description, access: kind === "read" ? "read" : "create, change and delete" };
}
