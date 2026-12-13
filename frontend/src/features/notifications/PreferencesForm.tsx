import { ChevronDownIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { useMe } from "@/features/auth";
import { cn } from "@/shared/lib/utils";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";
import { Switch } from "@/shared/ui/switch";
import {
  type Preference, type PreferenceChoice, type PreferenceGroup, usePreferences, useSavePreferenceGroup, useSavePreferences,
} from "./api";
import { usePushDevices } from "./push";

type Type = NonNullable<Preference["type"]>;

/**
 * What each type is about, in the words of the person receiving it. Types not listed read as their own name. Keyed by
 * name, so a label can land before its type does (GOAL_DUE_SOON comes with E36-S02).
 */
const LABELS: Record<string, { label: string; adminOnly?: boolean } | undefined> = {
  CLUB_APPROVED: { label: "A club I asked for is approved" },
  CLUB_REJECTED: { label: "A club I asked for is not approved" },
  CLUB_ARCHIVED: { label: "A club I'm in is archived" },
  CLUB_REVIVED: { label: "A club I was in is revived" },
  CLUB_CREATION_SUBMITTED: { label: "Someone asks for a new club", adminOnly: true },
  CLUB_REVIVAL_REQUESTED: { label: "Someone asks to revive a club", adminOnly: true },
  JOIN_REQUEST_RECEIVED: { label: "Someone asks to join a club I approve requests for" },
  JOIN_REQUEST_DECIDED: { label: "My request to join is answered" },
  OWNERSHIP_INVITATION_RECEIVED: { label: "I'm invited to co-own a club" },
  OWNERSHIP_CHANGED: { label: "I become, or stop being, an owner" },
  NEW_POST: { label: "New posts in my clubs" },
  NEW_COMMENT: { label: "Comments on my posts" },
  NEW_REPLY: { label: "Replies to my comments" },
  REPORT_RECEIVED: { label: "A report comes in for a club I moderate (or for admins)" },
  REPORT_HANDLED: { label: "A report I made is dealt with" },
  EVENT_SCHEDULED: { label: "New events in my clubs" },
  EVENT_UPDATED: { label: "An event I answered changes" },
  EVENT_CANCELLED: { label: "An event I answered is cancelled" },
  EVENT_REMINDER: { label: "Reminders before events I'm going to" },
  NEW_DIRECT_MESSAGE: { label: "Someone sends me a direct message" },
  DIRECT_MESSAGE_MENTION: { label: "Someone mentions me in a group conversation" },
  GROUP_INVITED: { label: "Someone asks me back into a group conversation" },
  GROUP_REMOVED: { label: "I'm removed from a group conversation" },
  FRIEND_REQUEST_RECEIVED: { label: "Someone sends me a friend request" },
  FRIEND_REQUEST_ACCEPTED: { label: "Someone accepts my friend request" },
  COMMUNITY_CONTENT_REMOVED: { label: "A moderator removes my post or message" },
  COMMUNITY_RULES_UPDATED: { label: "The community rules change" },
  PROFILE_PICTURE_REMOVED: { label: "An admin removes my profile picture" },
  GOAL_DUE_SOON: { label: "Something in a goal I joined is due tomorrow" },
  SUPPORT_TICKET_RECEIVED: { label: "A ticket I sent is received" },
  SUPPORT_TICKET_REPLIED: { label: "The team answers one of my tickets" },
  SUPPORT_TICKET_UPDATED: { label: "One of my tickets changes status" },
  SUPPORT_TICKET_CLOSED: { label: "One of my tickets is closed" },
  ACCESS_TOKEN_EXPIRING: { label: "One of my tokens expires within a week" },
  TWO_FACTOR_LOCKOUTS: { label: "An account's two-factor codes keep failing", adminOnly: true },
};

/** The six areas (E34-S05, U-09), in the order the page shows them, with what each covers. */
const AREAS: { group: PreferenceGroup; title: string; about: string }[] = [
  { group: "CLUBS", title: "Clubs", about: "Posts, replies, join requests, reports" },
  { group: "EVENTS", title: "Events", about: "New events, changes, reminders" },
  { group: "MESSAGES", title: "Messages", about: "Direct messages" },
  { group: "GOALS", title: "Goals", about: "Reminders and finished goals" },
  { group: "PEOPLE", title: "People", about: "Friends and the community" },
  { group: "ACCOUNT", title: "Account", about: "Support tickets, tokens, security" },
];

/** The area of a type: from the server, or worked out the same way (NotificationType.group) when it doesn't say. */
function areaOf(p: Preference): PreferenceGroup {
  if (p.group) return p.group;
  const t = p.type ?? "";
  if (t.startsWith("EVENT_")) return "EVENTS";
  if (t.startsWith("GOAL_")) return "GOALS";
  if (t === "NEW_DIRECT_MESSAGE" || t === "DIRECT_MESSAGE_MENTION" || t === "GROUP_INVITED" || t === "GROUP_REMOVED") return "MESSAGES";
  if (t.startsWith("FRIEND_") || t.startsWith("COMMUNITY_")) return "PEOPLE";
  if (t.startsWith("SUPPORT_") || t.startsWith("ACCESS_TOKEN_") || t.startsWith("TWO_FACTOR_")) return "ACCOUNT";
  return "CLUBS";
}

const labelOf = (type: Type) => LABELS[type]?.label
  ?? type.charAt(0) + type.slice(1).toLowerCase().replaceAll("_", " ");

function defaults(p: Preference): string {
  const on = [p.defaultInApp && "in-app", p.defaultEmail && "email", p.pushable && p.defaultPush && "push"].filter(Boolean) as string[];
  if (on.length === 0) return "Default: off";
  if (on.length === 1) return `Default: ${on[0]} only`;
  return `Default: ${on.slice(0, -1).join(", ")} and ${on.at(-1)}`;
}

const isDefault = (p: Preference) => p.inApp === p.defaultInApp && p.email === p.defaultEmail && (!p.pushable || !!p.push === !!p.defaultPush);

type Channel = "inApp" | "email" | "push";
const CHANNELS: { channel: Channel; name: string }[] = [
  { channel: "inApp", name: "In app" }, { channel: "email", name: "Email" }, { channel: "push", name: "Push" },
];

/** All on, all off, or some of each, for one channel of an area (push counts only the types that can push). */
function stateOf(rows: Preference[], channel: Channel): "on" | "off" | "some" | "none" {
  const counted = channel === "push" ? rows.filter((p) => p.pushable) : rows;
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
  const { data: preferences } = usePreferences();
  const save = useSavePreferences();
  const saveGroup = useSavePreferenceGroup();
  const [open, setOpen] = useState<ReadonlySet<PreferenceGroup>>(new Set());
  const [saved, setSaved] = useState("");
  const { data: devices } = usePushDevices();
  const pushOnSomewhere = (devices?.length ?? 0) > 0;

  if (!preferences) return <Skeleton className="h-64 w-full" />;
  const visible = preferences.filter((p) => p.type && (!LABELS[p.type]?.adminOnly || me?.admin));
  const changed = preferences.filter((p) => !isDefault(p));
  // PU-4: a polite "Saved." after each switch; a failure says so plainly (the switch has rolled back by then)
  const onError = () => { setSaved(""); toast.error("Couldn't save. Try again."); };
  const onSuccess = () => setSaved((now) => (now === "Saved." ? "Saved. " : "Saved."));   // changes, so it's read again

  function choose(choices: PreferenceChoice[]) {
    save.mutate(choices, { onError, onSuccess });
  }

  return (
    <div className="space-y-4">
      <p role="status" className="sr-only">{saved}</p>
      {AREAS.map(({ group, title, about }) => {
        const rows = visible.filter((p) => areaOf(p) === group);
        if (rows.length === 0) return null;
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
                  if (state === "none") return null;
                  return (
                    <label key={channel} className="flex items-center gap-2 text-sm font-semibold">
                      <Switch aria-label={`${title}: ${name.toLowerCase()}${state === "some" ? ", some on" : ""}`}
                              checked={state === "on"} disabled={saveGroup.isPending}
                              onCheckedChange={() => saveGroup.mutate({ group, [channel]: state !== "on" }, { onError, onSuccess })} />
                      <span>{name}{state === "some" && <span className="block font-mono text-[11px] font-normal text-muted-foreground">some</span>}</span>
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
              <table id={listId} className="mt-2 w-full text-sm">
                <caption className="sr-only">{title}: each kind</caption>
                <thead className="text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="text-left font-normal"><span className="sr-only">Notification</span></th>
                  <th scope="col" className="w-16 font-normal">In app</th>
                  <th scope="col" className="w-16 font-normal">Email</th>
                  <th scope="col" className="w-16 font-normal">Push{!pushOnSomewhere && <span className="block text-[11px]">Applies once a device has push on.</span>}</th>
                </tr>
                </thead>
                <tbody className="divide-y">
                {rows.map((p) => {
                  const type = p.type!;
                  const label = labelOf(type);
                  return (
                    <tr key={type}>
                      <th scope="row" className="py-2 pr-2 text-left font-normal">
                        <span className="flex flex-wrap items-center gap-2">{label}{!isDefault(p) && <Badge variant="secondary">Changed</Badge>}</span>
                        <span className="block text-xs text-muted-foreground">{defaults(p)}</span>
                      </th>
                      <td className="text-center">
                        <Switch aria-label={`${label}: in-app`} checked={!!p.inApp}
                                onCheckedChange={(on) => choose([choice(p, { inApp: on })])} />
                      </td>
                      <td className="text-center">
                        <Switch aria-label={`${label}: email`} checked={!!p.email}
                                onCheckedChange={(on) => choose([choice(p, { email: on })])} />
                      </td>
                      <td className="text-center">
                        {/* PU-3: a few types are email only, never pushed */}
                        {p.pushable
                          ? <Switch aria-label={`${label}: push`} checked={!!p.push} onCheckedChange={(on) => choose([choice(p, { push: on })])} />
                          : <span className="text-xs text-muted-foreground">Email only</span>}
                      </td>
                    </tr>
                  );
                })}
                </tbody>
              </table>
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
