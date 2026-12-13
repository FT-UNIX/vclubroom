import { useState } from "react";
import { Input } from "@/shared/ui/input";
import { type CampusGroup, type ClubGroup, useCampusGroups, useClubGroups } from "./api";
import { Checkbox } from "@/shared/ui/checkbox";
import { can, useMyMembership } from "@/features/membership";

/**
 * Picks groups for an access rule (E05-S03's AccessRuleEditor): the club's own, then campus groups (E15-S03), which
 * can be many (every pool and cursus synced from 42): a filter narrows them, and those already picked always show.
 * value and onChange are group ids.
 */
export function GroupPicker({ clubId, value, onChange, label = "Groups", readers = false }: {
  clubId: string;
  value: string[];
  onChange: (groupIds: string[]) => void;
  label?: string;
  /** R2C-21: these groups decide who reads the space, so a manager is told before shutting themselves out. */
  readers?: boolean;
}) {
  const { data: clubGroups } = useClubGroups(clubId);
  const { data: membership } = useMyMembership(clubId);
  // load-state: picker options
  const { data: campusGroups = [] } = useCampusGroups();
  const [filter, setFilter] = useState("");
  if (!clubGroups) return null;
  const query = filter.trim().toLowerCase();
  // R2C-21 (mine from #418): only club groups were chosen, I'm in none of them, and I don't see every space anyway.
  // A campus group might hold me (its membership isn't known here), so choosing one says nothing.
  const chosenClub = clubGroups.filter((g) => value.includes(g.id ?? ""));
  const shutOut = readers && !!membership && chosenClub.length > 0 && chosenClub.length === value.length && chosenClub.every((g) => g.mine === false)
    && !can(membership, "SPACE_ACCESS_ALL");
  const campusShown = campusGroups.filter((g) => value.includes(g.id ?? "") || !query || (g.name ?? "").toLowerCase().includes(query));

  function toggle(groupId: string, on: boolean) {
    onChange(on ? [...value, groupId] : value.filter((id) => id !== groupId));
  }

  return (
    <fieldset className="space-y-3">
      <legend className="sr-only">{label}</legend>
      <div className="space-y-1">
        <p className="text-xs font-medium text-muted-foreground">Club groups</p>
        {clubGroups.length === 0
          ? <p className="text-sm text-muted-foreground">
              {/* R2C-10: only point to a tab the viewer has */}
              {can(membership, "GROUP_MANAGE") ? "The club has no groups yet: create them in Settings › Groups." : "The club has no groups yet. Ask an owner to create groups."}
            </p>
          : clubGroups.map((group) => <GroupBox key={group.id} group={group} checked={value.includes(group.id ?? "")} onToggle={toggle} />)}
      </div>
      {campusGroups.length > 0 && (
        <div className="space-y-1">
          <p className="text-xs font-medium text-muted-foreground">Campus groups</p>
          {campusGroups.length > 8 && (
            <Input aria-label={`${label}: find a campus group`} placeholder="Find a campus group" className="h-8 max-w-64"
                   value={filter} onChange={(event) => setFilter(event.target.value)} />
          )}
          {campusShown.map((group) => <GroupBox key={group.id} group={group} checked={value.includes(group.id ?? "")} onToggle={toggle} />)}
        </div>
      )}
      {shutOut && <p className="text-sm text-muted-foreground">You aren't in these groups: you'll still manage the space but can't read it.</p>}
    </fieldset>
  );
}

function GroupBox({ group, checked, onToggle }: { group: ClubGroup | CampusGroup; checked: boolean; onToggle: (id: string, on: boolean) => void }) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <Checkbox checked={checked} onCheckedChange={(checked) => onToggle(group.id ?? "", checked)} />
      {group.name}
      <span className="text-muted-foreground">({group.memberCount ?? 0})</span>
    </label>
  );
}
