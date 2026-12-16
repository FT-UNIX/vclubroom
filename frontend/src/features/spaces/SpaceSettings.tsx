import { ArrowDownIcon, ArrowUpIcon, LockIcon, PlusIcon } from "lucide-react";
import { differs, useDiscardGuard } from "@/shared/ui/discardGuard";
import { useFieldFailures } from "@/shared/ui/fieldFailures";
import { announce } from "@/shared/lib/announce";
import { useEffect, useState } from "react";
import { useOutletContext, useSearchParams } from "@/shared/navigation";
import { toast } from "sonner";
import { api } from "@/shared/api/client";
import { useGroupNames } from "@/features/groups";
import { can, useMyMembership } from "@/features/membership";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";
import { ConfirmDialog, useLastNonNull } from "@/shared/ui/ConfirmDialog";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/shared/ui/dialog";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Field, FieldError, FieldLabel } from "@/shared/ui/field";
import { FullPageSpinner } from "@/shared/ui/FullPageSpinner";
import { Input } from "@/shared/ui/input";
import { AccessRuleEditor, audienceSentence } from "./AccessRuleEditor";
import {
  type Channel, type Rule, type Space, useAddChannel, useArchiveChannel, useArchiveSpace, useManagedSpaces, useSaveSpace,
  useUpdateChannel,
} from "./api";
import { ChannelIcon } from "./ChannelIcon";
import { ChoiceSelect } from "@/shared/ui/select";
import { toastError } from "@/shared/ui/toastError";
import { failedLoad } from "@/shared/ui/failedLoad";
import { isolate } from "@/shared/lib/bidi";
import { useMe } from "@/features/auth";

type Confirm = { title: string; description: string; label: string; action: string; run: () => Promise<unknown> } | null;

/**
 * Club settings › Spaces (E05-S03, SPACE_MANAGE): the club's spaces in order, who can read and post each one, and
 * their channels. Nothing is deleted: archiving makes a space or channel read-only and hides it from the sidebar.
 */
export function SpaceSettings() {
  const club = useOutletContext<{ id?: string }>();
  const clubId = club.id ?? "";
  const membershipQuery = useMyMembership(clubId);
  const membership = membershipQuery.data;
  const allowed = can(membership, "SPACE_MANAGE");
  const spacesQuery = useManagedSpaces(allowed ? clubId : "");
  const spaces = spacesQuery.data;
  const names = useGroupNames(allowed ? clubId : "");
  const save = useSaveSpace(clubId);
  const [editing, setEditing] = useState<Space | "new" | null>(null);
  // F1341-3: "Change who can read" lands here with ?edit={space}&focus=read: that space's dialog, at Who can read
  const [params] = useSearchParams();
  const editId = params.get("edit");
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    if (opened || !editId || !spaces) return;
    const target = spaces.find((space) => space.id === editId);
    if (target) setEditing(target);
    setOpened(true);
  }, [opened, editId, spaces]);
  const [confirm, setConfirm] = useState<Confirm>(null);

  // PT-18, #1137: a failed load says so, with Try again, before any spinner or empty state
  const failed = failedLoad([membershipQuery, spacesQuery], "spaces");
  if (failed) return failed;
  if (!membership) return <FullPageSpinner />;
  if (!allowed) {
    return <EmptyState icon={LockIcon} title="Only space managers see this" description="Ask an owner for a role with the Manage spaces permission." />;
  }
  if (!spaces) return <FullPageSpinner />;
  const active = spaces.filter((s) => !s.archived);

  function move(space: Space, by: number) {
    const from = active.findIndex((s) => s.id === space.id);
    const to = from + by;
    if (save.isPending || from < 0 || to < 0 || to >= active.length) return;            // CS-4: the ends do nothing
    save.mutate({ spaceId: space.id, position: (space.position ?? 0) + by }, {
      // CS-4 (#1702): said politely, as the arrows keep focus where it was
      onSuccess: () => announce(`${isolate(space.name ?? "")} moved to position ${to + 1} of ${active.length}.`),
      onError: (error) => toastError(error, "move the space"),
    });
  }

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Button onClick={() => setEditing("new")}><PlusIcon aria-hidden="true" /> New space</Button>
      </div>
      <ul aria-label="Spaces" className="space-y-3">
        {spaces.map((space) => (
          <li key={space.id}>
            <SpaceCard clubId={clubId} space={space} sentence={audienceSentence(rule(space, "read"), rule(space, "write"), names)}
                       first={active[0]?.id === space.id} last={active.at(-1)?.id === space.id}
                       onMove={(by) => move(space, by)} onEdit={() => setEditing(space)} onConfirm={setConfirm} />
          </li>
        ))}
      </ul>
      {editing !== null && <SpaceDialog clubId={clubId} space={editing === "new" ? null : editing} onClose={() => setEditing(null)}
                                        focusRead={!!editId && params.get("focus") === "read" && editing !== "new" && editing.id === editId} />}
      <ConfirmStep confirm={confirm} onClose={() => setConfirm(null)} />
    </div>
  );
}

function rule(space: Space, which: "read" | "write"): Rule {
  return which === "read"
    ? { level: space.readLevel ?? "CLUB_MEMBERS", groupIds: space.readGroupIds ?? [] }
    : { level: space.writeLevel ?? "CLUB_MEMBERS", groupIds: space.writeGroupIds ?? [] };
}

function SpaceCard({ clubId, space, sentence, first, last, onMove, onEdit, onConfirm }: {
  clubId: string;
  space: Space;
  sentence: string;
  first: boolean;
  last: boolean;
  onMove: (by: number) => void;
  onEdit: () => void;
  onConfirm: (confirm: Confirm) => void;
}) {
  const archive = useArchiveSpace(clubId);
  const archived = !!space.archived;
  return (
    <Card size="sm" className={archived ? "opacity-70" : undefined}>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <CardTitle className="flex items-center gap-2">{space.name}{archived && <Badge variant="secondary">Archived</Badge>}</CardTitle>
          <CardDescription>{sentence}</CardDescription>
        </div>
        {!archived && (
          <div className="flex flex-wrap gap-1">
            {/* CS-4 (#1702, PT-30): at the ends the arrows stay focusable (aria-disabled), so a space moved to the top keeps focus */}
            <Button variant="ghost" size="icon-sm" aria-label={`Move ${isolate(space.name)} up`} aria-disabled={first || undefined} onClick={() => { if (!first) onMove(-1); }}><ArrowUpIcon /></Button>
            <Button variant="ghost" size="icon-sm" aria-label={`Move ${isolate(space.name)} down`} aria-disabled={last || undefined} onClick={() => { if (!last) onMove(1); }}><ArrowDownIcon /></Button>
            <Button variant="outline" size="sm" onClick={onEdit}>Edit</Button>
            <Button variant="outline" size="sm" onClick={() => onConfirm({
              title: `Archive ${isolate(space.name)}?`,
              description: "It becomes read-only and leaves the sidebar. What was posted stays readable for those who could read it.",
              label: "Archive space",
              action: "archive the space",
              run: () => archive.mutateAsync(space.id ?? ""),
            })}>Archive…</Button>
          </div>
        )}
      </CardHeader>
      <CardContent className="space-y-2">
        <Channels clubId={clubId} space={space} onConfirm={onConfirm} />
      </CardContent>
    </Card>
  );
}

function Channels({ clubId, space, onConfirm }: { clubId: string; space: Space; onConfirm: (confirm: Confirm) => void }) {
  const update = useUpdateChannel(clubId);
  const archive = useArchiveChannel(clubId);
  const add = useAddChannel(clubId);
  const [renaming, setRenaming] = useState<Channel | null>(null);
  const [type, setType] = useState<"FORUM" | "CHAT">("FORUM");
  const [name, setName] = useState("");
  const [noName, setNoName] = useState(false);
  const channels = space.channels ?? [];
  const active = channels.filter((c) => !c.archived);
  const fail = (error: Error) => toastError(error, "save the change");

  function onAdd(event: React.FormEvent) {
    event.preventDefault();
    if (add.isPending) return;
    if (!name.trim()) {                                            // SR-2 (PT-30): say what's missing, at the field
      setNoName(true);
      document.getElementById(`new-channel-${space.id}`)?.focus();
      return;
    }
    add.mutate({ spaceId: space.id ?? "", type, name: name.trim() }, { onSuccess: () => setName(""), onError: fail });
  }

  return (
    <>
      {channels.length > 0 && (
        <ul aria-label={`Channels of ${isolate(space.name)}`} className="divide-y rounded-lg border">
          {channels.map((channel) => (
            <li key={channel.id} className="flex flex-wrap items-center gap-2 p-2 text-sm">
              <ChannelIcon type={channel.type} />
              <span translate="no" className="min-w-0 flex-1 line-clamp-2 break-words">{channel.name}</span>
              {channel.archived ? <Badge variant="secondary">Archived</Badge> : !space.archived && (
                <span className="flex gap-1">
                  <Button variant="ghost" size="icon-sm" aria-label={`Move ${isolate(channel.name)} up`} disabled={active[0]?.id === channel.id}
                          onClick={() => update.mutate({ channelId: channel.id ?? "", position: (channel.position ?? 0) - 1 }, { onError: fail })}><ArrowUpIcon /></Button>
                  <Button variant="ghost" size="icon-sm" aria-label={`Move ${isolate(channel.name)} down`} disabled={active.at(-1)?.id === channel.id}
                          onClick={() => update.mutate({ channelId: channel.id ?? "", position: (channel.position ?? 0) + 1 }, { onError: fail })}><ArrowDownIcon /></Button>
                  <Button variant="ghost" size="sm" onClick={() => setRenaming(channel)}>Rename</Button>
                  <Button variant="outline" size="sm" onClick={() => onConfirm({
                    title: `Archive #${isolate(channel.name)}?`,
                    description: "It becomes read-only and leaves the sidebar.",
                    label: "Archive channel",
                    action: "archive the channel",
                    run: () => archive.mutateAsync(channel.id ?? ""),
                  })}>Archive…</Button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {!space.archived && (
        <form onSubmit={onAdd} className="flex flex-wrap gap-2">
          <ChoiceSelect aria-label={`New channel type in ${isolate(space.name)}`} value={type} onValueChange={(next) => next && setType(next)}
                        options={[{ value: "FORUM", label: "Forum" }, { value: "CHAT", label: "Chat" }] as const} />
          <Input id={`new-channel-${space.id}`} aria-label={`New channel name in ${isolate(space.name)}`} placeholder="Channel name" maxLength={60} className="h-8 max-w-48"
                 value={name} onChange={(e) => { setName(e.target.value); setNoName(false); }}
                 aria-invalid={noName || undefined} aria-describedby={noName ? `new-channel-${space.id}-error` : undefined} />
          <Button type="submit" size="sm" variant="outline" aria-disabled={add.isPending || undefined}>Add channel</Button>
          {noName && <p id={`new-channel-${space.id}-error`} className="basis-full text-xs font-medium text-destructive-ink">Give the channel a name.</p>}
        </form>
      )}
      {renaming && <RenameChannelDialog clubId={clubId} channel={renaming} onClose={() => setRenaming(null)} />}
    </>
  );
}

/** Create a space (no space) or edit its name, description and rules. */
function SpaceDialog({ clubId, space, onClose, focusRead = false }: { clubId: string; space: Space | null; onClose: () => void; focusRead?: boolean }) {
  useEffect(() => {
    if (!focusRead) return;
    const timer = setTimeout(() => document.querySelector<HTMLElement>('[data-rule="read"] [role="radio"][aria-checked="true"]')?.focus());
    return () => clearTimeout(timer);
  }, [focusRead]);
  const save = useSaveSpace(clubId);
  const [name, setName] = useState(space?.name ?? "");
  const [description, setDescription] = useState(space?.description ?? "");
  const [read, setRead] = useState<Rule>(space ? rule(space, "read") : { level: "CLUB_MEMBERS", groupIds: [] });
  const [write, setWrite] = useState<Rule>(space ? rule(space, "write") : { level: "CLUB_MEMBERS", groupIds: [] });
  const emptyGroups = [read, write].some((r) => r.level === "GROUPS" && !(r.groupIds ?? []).length);
  const [tried, setTried] = useState(false);                         // #1702 (PT-30): what's missing, at its field
  // IV17-2 (#1385, PT-33): changes aren't dropped by Esc, Back or Cancel without asking
  const changed = differs({ name, description, read, write },
    { name: space?.name ?? "", description: space?.description ?? "", read: space ? rule(space, "read") : { level: "CLUB_MEMBERS", groupIds: [] },
      write: space ? rule(space, "write") : { level: "CLUB_MEMBERS", groupIds: [] } });
  const guard = useDiscardGuard({ changed, line: space ? `Your changes to ${isolate(space.name)} won't be saved.` : "The new space won't be created.", close: onClose });
  const { data: me } = useMe();
  const { data: membership } = useMyMembership(clubId);
  const [lockingOut, setLockingOut] = useState(false);

  /**
   * CM2-4 (#1079): would these rules take my own reading away? Owners and SPACE_ACCESS_ALL keep it; otherwise only
   * the chosen groups read, so I must be in one of them. A check that can't run doesn't hold the save up.
   */
  async function locksMeOut(): Promise<boolean> {
    if (!space || !me?.id || membership?.owner || can(membership, "SPACE_ACCESS_ALL") || read.level !== "GROUPS") return false;
    try {
      const lists = await Promise.all((read.groupIds ?? []).map(async (groupId) =>
        (await api.GET("/api/clubs/{clubId}/groups/{groupId}/members", { params: { path: { clubId, groupId } } })).data ?? []));
      return !lists.some((members) => members.some((m) => m.user?.id === me.id));
    } catch {
      return false;
    }
  }

  async function onSaveAsked() {
    if (save.isPending || checking) return;
    if (!name.trim() || emptyGroups) {
      setTried(true);
      if (!name.trim()) document.getElementById("space-name")?.focus();
      else document.querySelector<HTMLElement>('[data-rule] input, [data-rule] [role="combobox"], [data-rule] button')?.focus();
      return;
    }
    if (await locksMeOut()) setLockingOut(true);
    else onSave();
  }

  // #1146 (R3B-26): narrowing who can read it says who'd lose it first ("12 members will lose access to Leads.")
  const [losing, setLosing] = useState<number | null>(null);
  const [checking, setChecking] = useState(false);
  const readChanged = !!space && JSON.stringify(rule(space, "read")) !== JSON.stringify(read);

  async function onSave() {
    if (save.isPending || checking) return;
    if (readChanged && space?.id) {
      setChecking(true);
      try {
        const { data } = await api.GET("/api/spaces/{spaceId}/access-preview", {
          params: { path: { spaceId: space.id }, query: { readRule: read.level ?? "CLUB_MEMBERS", groups: (read.groupIds ?? []).join(",") || undefined } },
        });
        if ((data?.losing ?? 0) > 0) { setLosing(data!.losing); return; }
      } catch {
        // the count couldn't be had: save as before, the server still applies the rule
      } finally {
        setChecking(false);
      }
    }
    commit();
  }

  function commit2(resolve: () => void, reject: (e: unknown) => void) {
    save.mutate({ spaceId: space?.id, name: name.trim(), description: description.trim(), readRule: read, writeRule: write }, {
      onSuccess: () => { toast.success(`${isolate(name.trim())} saved.`); resolve(); onClose(); },
      onError: (error) => reject(error),
    });
  }

  // #1704: what the server refuses is said at its field
  const failures = useFieldFailures({
    words: { name: { required: "Give the space a name.", tooLong: "Use 60 characters or fewer." }, description: { tooLong: "Use 500 characters or fewer." } },
    ids: { name: "space-name", description: "space-description" },
  });
  const nameError = tried && !name.trim() ? "Give the space a name." : failures.errors.name;

  function commit() {
    save.mutate({ spaceId: space?.id, name: name.trim(), description: description.trim(), readRule: read, writeRule: write }, {
      onSuccess: () => {
        toast.success(space ? `${isolate(name.trim())} saved.` : `${isolate(name.trim())} created.`);
        onClose();
      },
      onError: (error) => { if (!failures.show(error)) toastError(error, "save the space"); },
    });
  }

  return (
    <Dialog open onOpenChange={guard.onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{space ? `Edit ${isolate(space.name)}` : "New space"}</DialogTitle>
          <DialogDescription>{space ? "Its address stays the same." : "Add channels to it once it is created."}</DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel htmlFor="space-name">Name</FieldLabel>
          <Input id="space-name" maxLength={60} value={name} onChange={(e) => { setName(e.target.value); failures.clear("name"); }} placeholder="Board room"
                 aria-invalid={!!nameError || undefined} aria-describedby={nameError ? "space-name-error" : undefined} />
          {nameError && <p id="space-name-error" className="text-xs font-medium text-destructive-ink">{nameError}</p>}
        </Field>
        <Field>
          <FieldLabel htmlFor="space-description">Description (optional)</FieldLabel>
          <Input id="space-description" maxLength={500} value={description} onChange={(e) => { setDescription(e.target.value); failures.clear("description"); }} />
          {failures.errors.description && <FieldError>{failures.errors.description}</FieldError>}
        </Field>
        <AccessRuleEditor clubId={clubId} read={read} write={write} onChange={(r, w) => { setRead(r); setWrite(w); }} />
        {tried && emptyGroups && <p role="alert" className="text-xs font-medium text-destructive-ink">Choose at least one group.</p>}
        <DialogFooter>
          <Button variant="ghost" onClick={guard.requestClose}>Cancel</Button>
          <Button busy={save.isPending || checking} onClick={() => void onSaveAsked()}>{space ? "Save" : "Create space"}</Button>
        </DialogFooter>
      </DialogContent>
      {guard.confirm}
      {lockingOut && (
        <ConfirmDialog action="save the space" open onClose={() => setLockingOut(false)} title={`Lose access to ${isolate(space?.name)}?`}
                       description={`You'll stop being able to read ${isolate(space?.name)}. Only an owner or another space manager can give it back.`}
                       confirmLabel="Save anyway" cancelLabel="Cancel"
                       onConfirm={() => { setLockingOut(false); onSave(); return Promise.resolve(); }} />
      )}
      {/* #1146 (R3B-26, design lead): who'd lose reading it, before it's saved */}
      <ConfirmDialog action="save the space" open={losing !== null} onClose={() => setLosing(null)} tone="default"
                     title={`Change who can read ${isolate(space?.name ?? "this space")}?`}
                     description={`${losing === 1 ? "1 member" : `${losing ?? 0} members`} will lose access to ${isolate(space?.name ?? "this space")}. They won't see its channels any more. You can open it to them again later.`}
                     confirmLabel="Save" cancelLabel="Cancel" onConfirm={() => new Promise<void>((resolve, reject) => commit2(resolve, reject))} />
    </Dialog>
  );
}

function RenameChannelDialog({ clubId, channel, onClose }: { clubId: string; channel: Channel; onClose: () => void }) {
  const update = useUpdateChannel(clubId);
  const [name, setName] = useState(channel.name ?? "");
  const failures = useFieldFailures({                                // #1704
    words: { name: { required: "Give the channel a name.", tooLong: "Use 60 characters or fewer." } },
    ids: { name: "channel-name" },
  });
  const [noName, setNoName] = useState(false);                       // IV6-1 (#1384): Rename stays pressable
  const guard = useDiscardGuard({ changed: differs(name, channel.name ?? ""), line: "The new name won't be saved.", close: onClose });   // IV17-2
  const nameError = noName ? "Give the channel a name." : failures.errors.name;
  const rename = () => {
    if (update.isPending) return;
    if (!name.trim()) { setNoName(true); document.getElementById("channel-name")?.focus(); return; }
    update.mutate({ channelId: channel.id ?? "", name: name.trim() }, { onSuccess: onClose, onError: (e) => { if (!failures.show(e)) toastError(e, "rename the channel"); } });
  };
  return (
    <Dialog open onOpenChange={guard.onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Rename #{isolate(channel.name)}</DialogTitle>
          <DialogDescription>Its address stays the same.</DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel htmlFor="channel-name">Name</FieldLabel>
          <Input id="channel-name" maxLength={60} value={name} onChange={(e) => { setName(e.target.value); setNoName(false); failures.clear("name"); }}
                 onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); rename(); } }} />
          {nameError && <FieldError>{nameError}</FieldError>}
        </Field>
        <DialogFooter>
          <Button variant="ghost" onClick={guard.requestClose}>Cancel</Button>
          <Button busy={update.isPending} onClick={rename}>Rename</Button>
        </DialogFooter>
      </DialogContent>
      {guard.confirm}
    </Dialog>
  );
}

function ConfirmStep({ confirm, onClose }: { confirm: Confirm; onClose: () => void }) {
  const shown = useLastNonNull(confirm);                       // keeps its words while the dialog fades out
  return (
    <ConfirmDialog action={shown?.action ?? "archive it"} open={confirm !== null} onClose={onClose} title={shown?.title ?? ""} description={shown?.description ?? ""}
                   confirmLabel={shown?.label ?? ""} busyLabel="Archiving…" onConfirm={() => confirm?.run() ?? Promise.resolve()} />
  );
}
