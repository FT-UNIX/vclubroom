import { ChevronDownIcon } from "lucide-react";
import { useState } from "react";
import { useMe } from "@/features/auth";
import { cn } from "@/shared/lib/utils";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";
import { Switch } from "@/shared/ui/switch";
import { failedLoad } from "@/shared/ui/failedLoad";
import {
  type Preference, type PreferenceChoice, type PreferenceGroup, usePreferences, useSavePreferenceGroup, useSavePreferences,
} from "./api";
import { usePushDevices } from "./push";
import { LABELS } from "./labels";
import { toastError } from "@/shared/ui/toastError";

type Type = NonNullable<Preference["type"]>;


/**
 * What each area is called and covers (E34-S05, U-09). Every group the server can send has one (a Record, so a new
 * group fails the type check), and the page shows them in the server's order (#1328), each only when it has rows.
 * Badges stay hidden (F407-1).
 */
export const AREAS: Record<PreferenceGroup, { title: string; about: string; hidden?: boolean }> = {
  CLUBS: { title: "Clubs", about: "Posts, replies, join requests, owners and club news" },
  EVENTS: { title: "Events", about: "New events, changes, reminders" },
  MESSAGES: { title: "Messages", about: "Direct and group messages, mentions" },
  GOALS: { title: "Goals", about: "Things due, and goals that start and end" },          // NS-5
  PEOPLE: { title: "People", about: "Community" },
  BADGES: { title: "Badges", about: "Badges you earn", hidden: true },
  MODERATION: { title: "Moderation", about: "Reports to review, and what happened to yours" },
  ACCOUNT: { title: "Account", about: "Help & feedback requests, tokens, security" },
  ADMIN: { title: "Admin", about: "Clubs to approve, revivals, two-factor lockouts" },
};

/** The area of a type: from the server, or worked out the same way (NotificationType.group) when it doesn't say. */
// N-1: a table cell from 480 px; below it, a 44 px row with the switch and its visible name
const CELL = "text-center max-[480px]:flex max-[480px]:min-h-11 max-[480px]:items-center max-[480px]:gap-2 max-[480px]:text-left";
const CELL_LABEL = "text-sm min-[480px]:hidden";

function areaOf(p: Preference): PreferenceGroup {
  if (p.group) return p.group;
  const t = p.type ?? "";
  if (t.startsWith("EVENT_")) return "EVENTS";
  if (t.startsWith("GOAL_")) return "GOALS";
  if (t === "NEW_DIRECT_MESSAGE" || t === "DIRECT_MESSAGE_MENTION" || t === "GROUP_INVITED" || t === "GROUP_REMOVED") return "MESSAGES";
  if (t.startsWith("FRIEND_") || t.startsWith("COMMUNITY_")) return "PEOPLE";
  if (t.startsWith("SUPPORT_") || t.startsWith("ACCESS_TOKEN_") || t.startsWith("TWO_FACTOR_") || t.startsWith("ADMIN_RIGHTS_")) return "ACCOUNT";
  return "CLUBS";
}

const labelOf = (type: Type) => LABELS[type]?.label
  ?? type.charAt(0) + type.slice(1).toLowerCase().replaceAll("_", " ");

/**
 * NT-7 (#1178): broadcasts reach the bell only until one-click unsubscribe (#1045, v1.6.0). The server ignores a stored
 * email choice for these, so their email column says so instead of a switch.
 */
const BELL_ONLY: ReadonlySet<string> = new Set([
  "CLUBROOM_NAME_ASSIGNED", "FT_LOGIN_SHOWN_AGAIN", "CLUB_ARCHIVED", "CLUB_REVIVED", "COMMUNITY_RULES_UPDATED",
]);
const bellOnly = (p: Preference) => BELL_ONLY.has(p.type ?? "");

function defaults(p: Preference): string {
  const on = [p.defaultInApp && "in-app", p.defaultEmail && !bellOnly(p) && "email", p.pushable && p.defaultPush && "push"].filter(Boolean) as string[];
  if (on.length === 0) return "Default: off";
  if (on.length === 1) return `Default: ${on[0]} only`;
  return `Default: ${on.slice(0, -1).join(", ")} and ${on.at(-1)}`;
}

// NT-7: a bell-only type's stored email choice doesn't count, since the server ignores it
const isDefault = (p: Preference) => p.inApp === p.defaultInApp && (bellOnly(p) || p.email === p.defaultEmail)
  && (!p.pushable || !!p.push === !!p.defaultPush);

type Channel = "inApp" | "email" | "push";
const CHANNELS: { channel: Channel; name: string }[] = [
  { channel: "inApp", name: "In app" }, { channel: "email", name: "Email" }, { channel: "push", name: "Push" },
];

/** All on, all off, or some of each, for one channel of an area (push counts only the types that can push). */
function stateOf(rows: Preference[], channel: Channel): "on" | "off" | "some" | "none" {
  const counted = channel === "push" ? rows.filter((p) => p.pushable) : channel === "email" ? rows.filter((p) => !bellOnly(p)) : rows;
  if (counted.length === 0) return "none";
  const on = counted.filter((p) => p[channel]).length;
  return on === counted.length ? "on" : on === 0 ? "off" : "some";
}

/** One type's choices, with some changed; push only for a type that can push (an older server leaves it as it was). */
function choice(p: Preference, change: Partial<Record<Channel, boolean>>): PreferenceChoice {
  const { push, ...rest } = { inApp: !!p.inApp, email: !!p.email, push: !!p.push, ...change };
  return { type: p.type!, ...rest, ...(p.pushable ? { push } : {}) };
}

/**
 * Notifications by area (E34-S05, U-09): one in-app and one email switch per area, and "Fine-tune" for each kind
 * (R-15). Every switch saves at once; only what differs from the defaults is stored.
 */
export function PreferencesForm() {
  const { data: me } = useMe();
  const preferencesQuery = usePreferences();
  const preferences = preferencesQuery.data;
  const save = useSavePreferences();
  const saveGroup = useSavePreferenceGroup();
  const [open, setOpen] = useState<ReadonlySet<PreferenceGroup>>(new Set());
  const [saved, setSaved] = useState("");
  const { data: devices } = usePushDevices();
  const pushOnSomewhere = (devices?.length ?? 0) > 0;

  // PT-18, #1137: a failed load says so, with Try again, before any spinner or empty state
  const failed = failedLoad([preferencesQuery], "your notification settings");
  if (failed) return failed;
  if (!preferences) return <Skeleton className="h-64 w-full" />;
  const visible = preferences.filter((p) => p.type && (!LABELS[p.type]?.adminOnly || me?.admin));
  const changed = preferences.filter((p) => !isDefault(p));
  // PU-4: a polite "Saved." after each switch; a failure says so, in our words (#452; the switch has rolled back by then)
  const onError = (error: Error) => { setSaved(""); toastError(error, "save your preferences"); };
  const onSuccess = () => setSaved((now) => (now === "Saved." ? "Saved. " : "Saved."));   // changes, so it's read again

  function choose(choices: PreferenceChoice[]) {
    save.mutate(choices, { onError, onSuccess });
  }

  return (
    <div className="space-y-4">
      <p role="status" className="sr-only">{saved}</p>
      {/* SM-6 (N-2): what no switch here turns off */}
      <p className="text-sm text-muted-foreground">
        Security notifications always reach you in Clubroom and by email: new logins, password and two-factor changes, changes to how you log in, email confirmations, changes an admin makes to your account, being removed from a club, and invitations to co-own a club.
      </p>
      {[...new Set(visible.map(areaOf))].map((group) => {
        const area = AREAS[group];
        if (!area || area.hidden) return null;
        const { title, about } = area;
        const rows = visible.filter((p) => areaOf(p) === group);
        const expanded = open.has(group);
        const listId = `kinds-${group.toLowerCase()}`;
        return (
          <section key={group} aria-labelledby={`area-${group}`} className="rounded-xl border bg-card p-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <h3 id={`area-${group}`} className="font-bold">{title}</h3>
                <p className="text-sm text-muted-foreground">{about}</p>
              </div>
              <div className="flex gap-4">
                {CHANNELS.map(({ channel, name }) => {
                  const state = stateOf(rows, channel);
                  // NT-7: the area's email switch covers the kinds that can email; with none, it says in the app only
                  if (state === "none" && channel === "email") {
                    return <span key={channel} className="self-center text-xs text-muted-foreground">In the app only</span>;
                  }
                  if (state === "none") return null;
                  return (
                    <label key={channel} className="flex items-center gap-2 text-sm font-semibold">
                      <Switch aria-label={`${title}: ${name.toLowerCase()}${state === "some" ? ", some on" : ""}`}
                              // DZ-3 (FC2-5): aria-disabled while saving, so focus stays; presses wait for the answer
                              checked={state === "on"} aria-disabled={saveGroup.isPending || undefined}
                              onCheckedChange={() => !saveGroup.isPending && saveGroup.mutate({ group, [channel]: state !== "on" }, { onError, onSuccess })} />
                      <span>{name}{state === "some" && <span className="block text-xs font-normal text-muted-foreground">some</span>}</span>
                    </label>
                  );
                })}
              </div>
            </div>
            <button type="button" aria-expanded={expanded} aria-controls={listId}
                    onClick={() => setOpen((now) => {
                      const next = new Set(now);
                      if (expanded) next.delete(group); else next.add(group);
                      return next;
                    })}
                    className="mt-3 inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-link outline-hidden hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-0">
              <ChevronDownIcon aria-hidden="true" className={cn("size-4 transition-transform", expanded && "rotate-180")} />
              Fine-tune each kind ({rows.length})
            </button>
            {expanded && (
              <>
              {/* N-1: below 480 px each kind is a block, its label first, then three labelled 44 px switches; a table from 480 px */}
              <table id={listId} className="mt-2 w-full text-sm max-[480px]:block">
                <caption className="sr-only">{title}: each kind</caption>{/* rtl-ok: a fixed product label */}
                <thead className="text-xs text-muted-foreground max-[480px]:hidden">
                <tr>
                  <th scope="col" className="text-left font-normal"><span className="sr-only">Notification</span></th>
                  <th scope="col" className="w-16 font-normal">In app</th>
                  <th scope="col" className="w-16 font-normal">Email</th>
                  <th scope="col" className="w-16 font-normal">Push</th>
                </tr>
                </thead>
                <tbody className="divide-y max-[480px]:block">
                {rows.map((p) => {
                  const type = p.type!;
                  const label = labelOf(type);
                  return (
                    <tr key={type} className="max-[480px]:grid max-[480px]:grid-cols-3 max-[480px]:gap-x-2 max-[480px]:py-2">
                      <th scope="row" className="py-2 pr-2 text-left font-normal max-[480px]:col-span-3 max-[480px]:block max-[480px]:pt-0">
                        <span className="flex flex-wrap items-center gap-2">{label}{!isDefault(p) && <Badge variant="secondary">Changed</Badge>}</span>
                        <span className="block text-xs text-muted-foreground">{defaults(p)}</span>
                      </th>
                      <td className={CELL}>
                        <Switch aria-label={`${label}: in-app`} checked={!!p.inApp}
                                onCheckedChange={(on) => choose([choice(p, { inApp: on })])} />
                        <span aria-hidden="true" className={CELL_LABEL}>In app</span>
                      </td>
                      <td className={CELL}>
                        {bellOnly(p) ? <span className="text-xs text-muted-foreground"><span className="min-[480px]:hidden">Email: </span>In the app only</span> : <>
                          <Switch aria-label={`${label}: email`} checked={!!p.email}
                                  onCheckedChange={(on) => choose([choice(p, { email: on })])} />
                          <span aria-hidden="true" className={CELL_LABEL}>Email</span>
                        </>}
                      </td>
                      <td className={CELL}>
                        {/* PU-3: a few types are email only, never pushed */}
                        {p.pushable
                          ? <>
                              <Switch aria-label={`${label}: push`} checked={!!p.push} onCheckedChange={(on) => choose([choice(p, { push: on })])} />
                              <span aria-hidden="true" className={CELL_LABEL}>Push</span>
                            </>
                          : <span className="text-xs text-muted-foreground"><span className="min-[480px]:hidden">Push: </span><span>{bellOnly(p) ? "In the app only" : "Email only"}</span></span>}
                      </td>
                    </tr>
                  );
                })}
                </tbody>
              </table>
              {/* NP-2: one line under the table, not an 11 px note in the Push header (TO REVIEW: the first sentence) */}
              {!pushOnSomewhere && (
                <p className="mt-2 text-sm text-muted-foreground">
                  Push applies once a device has push on. <a href="#this-device" className="text-link underline underline-offset-4">Turn on push on this device</a>
                </p>
              )}
              </>
            )}
          </section>
        );
      })}
      <Button variant="outline" size="sm" disabled={changed.length === 0 || save.isPending}
              onClick={() => choose(changed.map((p) => choice(p, { inApp: !!p.defaultInApp, email: !!p.defaultEmail, push: !!p.defaultPush })))}>
        Restore the defaults
      </Button>
    </div>
  );
}
