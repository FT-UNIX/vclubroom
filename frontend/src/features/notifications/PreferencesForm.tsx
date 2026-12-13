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
import { LABELS } from "./labels";

type Type = NonNullable<Preference["type"]>;


/** The six areas (E34-S05, U-09), in the order the page shows them, with what each covers. */
const AREAS: { group: PreferenceGroup; title: string; about: string }[] = [
  { group: "CLUBS", title: "Clubs", about: "Posts, replies, join requests, owners and club news" },
  { group: "EVENTS", title: "Events", about: "New events, changes, reminders" },
  { group: "MESSAGES", title: "Messages", about: "Direct and group messages, mentions" },
  { group: "GOALS", title: "Goals", about: "Things due" },
  { group: "PEOPLE", title: "People", about: "Community" },
  { group: "ACCOUNT", title: "Account", about: "Help & feedback requests, tokens, security" },
];

/** The area of a type: from the server, or worked out the same way (NotificationType.group) when it doesn't say. */
function areaOf(p: Preference): PreferenceGroup {
  if (p.group) return p.group;
  const t = p.type ?? "";
  if (t.startsWith("EVENT_")) return "EVENTS";
  if (t.startsWith("GOAL_")) return "GOALS";
  if (t === "NEW_DIRECT_MESSAGE" || t === "DIRECT_MESSAGE_MENTION") return "MESSAGES";
  if (t.startsWith("FRIEND_") || t.startsWith("COMMUNITY_")) return "PEOPLE";
  if (t.startsWith("SUPPORT_") || t.startsWith("ACCESS_TOKEN_") || t.startsWith("TWO_FACTOR_")) return "ACCOUNT";
  return "CLUBS";
}

const labelOf = (type: Type) => LABELS[type]?.label
  ?? type.charAt(0) + type.slice(1).toLowerCase().replaceAll("_", " ");

function defaults(p: Preference): string {
  if (p.defaultInApp && p.defaultEmail) return "Default: in-app and email";
  if (p.defaultInApp) return "Default: in-app only";
  return p.defaultEmail ? "Default: email only" : "Default: off";
}

const isDefault = (p: Preference) => p.inApp === p.defaultInApp && p.email === p.defaultEmail;

type Channel = "inApp" | "email";

/** All on, all off, or some of each, for one channel of an area. */
function stateOf(rows: Preference[], channel: Channel): "on" | "off" | "some" {
  const on = rows.filter((p) => p[channel]).length;
  return on === rows.length ? "on" : on === 0 ? "off" : "some";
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

  if (!preferences) return <Skeleton className="h-64 w-full" />;
  const visible = preferences.filter((p) => p.type && (!LABELS[p.type]?.adminOnly || me?.admin));
  const changed = preferences.filter((p) => !isDefault(p));
  const onError = (error: Error) => toast.error(error.message);

  function choose(choices: PreferenceChoice[]) {
    save.mutate(choices, { onError });
  }

  return (
    <div className="space-y-4">
      {/* SM-6 (N-2): what no switch here turns off */}
      <p className="text-sm text-muted-foreground">
        Security notifications always reach you in Clubroom and by email: new logins, password and two-factor changes, admin actions on your account, and invitations to co-own a club.
      </p>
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
                {(["inApp", "email"] as const).map((channel) => {
                  const state = stateOf(rows, channel);
                  const name = channel === "inApp" ? "In app" : "Email";
                  return (
                    <label key={channel} className="flex items-center gap-2 text-sm font-semibold">
                      <Switch aria-label={`${title}: ${name.toLowerCase()}${state === "some" ? ", some on" : ""}`}
                              checked={state === "on"} disabled={saveGroup.isPending}
                              onCheckedChange={() => saveGroup.mutate({ group, [channel]: state !== "on" }, { onError })} />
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
                    className="mt-3 inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-link outline-none hover:underline focus-visible:outline-2 focus-visible:outline-ring sm:min-h-0">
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
                                onCheckedChange={(on) => choose([{ type, inApp: on, email: !!p.email }])} />
                      </td>
                      <td className="text-center">
                        <Switch aria-label={`${label}: email`} checked={!!p.email}
                                onCheckedChange={(on) => choose([{ type, inApp: !!p.inApp, email: on }])} />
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
              onClick={() => choose(changed.map((p) => ({ type: p.type!, inApp: !!p.defaultInApp, email: !!p.defaultEmail })))}>
        Restore the defaults
      </Button>
    </div>
  );
}
