import { UsersIcon } from "lucide-react";
import { differs, useDiscardGuard } from "@/shared/ui/discardGuard";
import { useFieldFailures } from "@/shared/ui/fieldFailures";
import { type ReactNode, useState } from "react";
import { useNavigate } from "@/shared/navigation";
import { toast } from "sonner";
import { useFriends } from "@/features/friends";
import { MediaPicker } from "@/features/media";
import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { Textarea } from "@/shared/ui/textarea";
import { AccountLabel } from "@/shared/ui/AccountLabel";
import { PersonLink } from "@/shared/ui/PersonLink";
import { type Conversation, useGroupAction } from "./api";
import { CharacterCount, counterShown, overLimitError, textLength } from "@/shared/ui/CharacterCount";
import { toastError } from "@/shared/ui/toastError";

/** The most people a group holds (failure-copy.md GROUP_FULL). */
const GROUP_MAX = 20;
import { useUndoable } from "@/shared/ui/useUndoable";
import { isolate, personName } from "@/shared/lib/bidi";

/**
 * A group's people (E27-S03): anyone adds a friend, whoever started it removes people, anyone renames it or leaves.
 * E38-S04: anyone sets its picture and description (each change is a line in the conversation).
 * The server checks each of these too.
 */
export function GroupPanel({ conversation, meId, trigger }: {
  conversation: Conversation; meId?: string;
  /** E58-S06: what opens the panel (the header's stacked avatars); a "People (n)" button by default. */
  trigger?: (open: () => void) => ReactNode;
}) {
  const id = conversation.id ?? "";
  const [open, setOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [title, setTitle] = useState(conversation.title ?? "");
  const [description, setDescription] = useState(conversation.description ?? "");
  const [long, setLong] = useState(false);                 // FM-1: tried to save a description over the limit
  const descriptionLong = long && textLength(description) > 200;
  const [pickerKey, setPickerKey] = useState(0);
  const act = useGroupAction(id);
  const undo = useUndoable();                        // DC-1: removing a person or the picture goes at once, with Undo
  const { data: friends } = useFriends();
  const people = (conversation.people ?? []).filter((p) => !undo.isHidden(`person:${p.id}`));
  const invited = conversation.invited ?? [];
  // someone waiting to be removed isn't addable yet; nor is someone already invited
  const inIt = new Set([...(conversation.people ?? []), ...invited].map((p) => p.id));
  const addable = (Array.isArray(friends) ? friends : []).filter((f) => f.person?.id && !inIt.has(f.person.id));
  const creator = !!meId && conversation.createdBy === meId;
  // #1704 (PT-31): a name or description the server finds too long is said at its field, keeping the text
  const failures = useFieldFailures({
    words: { title: { tooLong: "Use 80 characters or fewer." }, description: { tooLong: "Use 200 characters or fewer." } },
    codes: {
      CONVERSATION_TITLE_INVALID: ["title", "Use 80 characters or fewer."],
      CONVERSATION_DESCRIPTION_INVALID: ["description", "Use 200 characters or fewer."],
    },
    ids: { title: "group-title", description: "group-description" },
  });
  // IV17-2 (#1385, PT-33): an unsaved name or description isn't dropped by Esc or Back without asking; discarding puts
  // back what's saved, so the panel opens on it next time
  const guard = useDiscardGuard({
    changed: differs({ title, description }, { title: conversation.title ?? "", description: conversation.description ?? "" }),
    line: "Your changes to the name and description won't be saved.",
    close: () => { setTitle(conversation.title ?? ""); setDescription(conversation.description ?? ""); setLong(false); setOpen(false); },
  });
  const descriptionError = descriptionLong ? overLimitError(textLength(description), 200) : failures.errors.description;
  const run = (action: Parameters<typeof act.mutate>[0], done: string) =>
    act.mutate(action, { onSuccess: () => toast.success(done), onError: (e) => { if (!failures.show(e)) toastError(e, "change the group"); } });
  // PF-1/PF-2 (#1203): someone who left is invited, not added. F357-5: a refusal by its code (failure-copy.md), never
  // the reason; F357-6: an invitation reads as a first one ("invited back" waits for the server to say it's a rejoin)
  // GC-2 (#1702, PT-30): only the action that runs is busy; the other buttons wait (aria-disabled), keeping focus
  const running = (kind: string, userId?: string) => {
    const v = act.variables as { kind?: string; userId?: string } | undefined;
    return act.isPending && v?.kind === kind && (userId === undefined || v.userId === userId);
  };
  const add = (userId: string, name: string) => act.mutate({ kind: "add", userId }, {
    onSuccess: (group) => toast.success(group?.invited?.some((p) => p.id === userId) ? `${isolate(name)} was invited.` : `${isolate(name)} joined.`),
    onError: (e) => toastError(e, `add ${isolate(name)}`, { known: {
      GROUP_ADD_NOT_ALLOWED: `${isolate(name)} can't be added to this group.`,
      GROUP_INVITE_PAUSED: `${isolate(name)} can't be invited to this group right now.`,
      GROUP_FULL: `A group has at most ${GROUP_MAX} people.`,
    } }),
  });

  return (
    <>
      {trigger ? trigger(() => setOpen(true))
        : <Button variant="outline" size="sm" onClick={() => setOpen(true)}><UsersIcon aria-hidden="true" /> People ({people.length + 1})</Button>}
      <Dialog open={open} onOpenChange={(next, details) => { if (next) setOpen(true); else guard.onOpenChange(next, details); }}>
        <DialogContent>
          <DialogHeader>
            {/* MD-4 (#1758): room for the close button beside it at large text */}
            <DialogTitle className="pr-10">About this group</DialogTitle>
            <DialogDescription>Everyone in it sees changes here. New people see the conversation from when they're added.</DialogDescription>
          </DialogHeader>
          {/* MD-4 (#1758): at large text every row wraps inside the panel, never past it */}
          <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); if (!act.isPending) run({ kind: "rename", title }, "Group renamed."); }}>
            <Input id="group-title" aria-label="Group name" placeholder="Group name" maxLength={80} value={title} className="min-w-0 flex-1 basis-40"
                   onChange={(e) => { setTitle(e.target.value); failures.clear("title"); }}
                   aria-invalid={!!failures.errors.title || undefined} aria-describedby={failures.errors.title ? "group-title-error" : undefined} />
            <Button type="submit" variant="outline" disabled={title === (conversation.title ?? "")} busy={running("rename")}
                    aria-disabled={(act.isPending && !running("rename")) || undefined}>Rename</Button>
          </form>
          {failures.errors.title && <p id="group-title-error" className="-mt-2 text-xs font-medium text-destructive-ink">{failures.errors.title}</p>}
          <form className="space-y-2" onSubmit={(e) => {
            e.preventDefault();
            if (textLength(description) > 200) { setLong(true); document.getElementById("group-description")?.focus(); return; }   // FM-1
            if (!act.isPending) run({ kind: "describe", description }, description.trim() ? "Description saved." : "Description removed.");
          }}>
            {/* FM-1 (#1355): no maxLength, so a pasted description isn't cut; the shared counter replaces the old n/200 */}
            {/* HV-3 (#1389): the header cuts the description to a line, so here it shows whole: the box grows with it */}
            <Textarea id="group-description" aria-label="Description" placeholder="What's this group for?" className="resize-none field-sizing-content"
                      // #1389 L: where field-sizing isn't supported, the height counts line breaks as well as length
                      rows={Math.min(6, Math.max(2, description.split("\n").reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 40)), 0)))}
                      value={description} onChange={(e) => { setDescription(e.target.value); failures.clear("description"); }}
                      aria-invalid={!!descriptionError || undefined}
                      aria-describedby={[counterShown(textLength(description), 200) && "group-description-count", descriptionError && "group-description-error"].filter(Boolean).join(" ") || undefined} />
            {descriptionError && <span id="group-description-error" className="text-xs font-medium text-destructive-ink">{descriptionError}</span>}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CharacterCount id="group-description-count" length={textLength(description)} limit={200} />
              <Button type="submit" variant="outline" size="sm" disabled={description === (conversation.description ?? "")}
                      busy={running("describe")} aria-disabled={(act.isPending && !running("describe")) || undefined}
                      className="ml-auto h-auto min-h-8 max-w-full whitespace-normal">Save description</Button>
            </div>
          </form>
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Picture</legend>
            {conversation.picture?.url && !undo.isHidden("picture") && (
              <div className="flex flex-wrap items-center gap-3">
                <img src={conversation.picture.url} alt="The group's current picture" className="size-12 rounded-lg object-cover" />
                <Button type="button" variant="outline" size="sm" busy={running("picture")} aria-disabled={(act.isPending && !running("picture")) || undefined}
                        onClick={() => !act.isPending && undo.run("picture", { message: "Picture removed.", action: "remove the picture",
                          commit: () => act.mutateAsync({ kind: "picture", mediaId: null }) })}>Remove</Button>
              </div>
            )}
            <MediaPicker key={pickerKey} purpose="GROUP_PICTURE" max={1}
                         onChange={(ids) => {
                           if (!ids[0]) return;
                           act.mutate({ kind: "picture", mediaId: ids[0] }, {
                             onSuccess: () => { toast.success("Picture changed."); setPickerKey((k) => k + 1); },
                             onError: (e) => toastError(e, "change the picture"),
                           });
                         }} />
          </fieldset>
          <ul aria-label="People" className="divide-y rounded-lg border">
            <li className="p-3 text-sm">You{creator && " · started it"}</li>
            {people.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 p-3 text-sm">
                <span className="min-w-0 break-words">
                  <PersonLink login={p.login} name={p.displayName ?? p.login} /><AccountLabel label={p.label} />
                  {p.id === conversation.createdBy && <span className="text-muted-foreground"> · started it</span>}
                </span>
                {creator && (
                  // GC-1 (as LN-1): the name starts with what the button shows, so voice control matches it
                  <Button variant="ghost" size="sm" aria-label={`Remove from group: ${isolate(p.displayName ?? p.login)}`}
                          busy={running("remove", p.id)} aria-disabled={(act.isPending && !running("remove", p.id)) || undefined}
                          onClick={() => !act.isPending && undo.run(`person:${p.id}`, { message: `${isolate(p.displayName ?? p.login)} was removed.`, action: `remove ${isolate(p.displayName ?? p.login)}`,
                            commit: () => act.mutateAsync({ kind: "remove", userId: p.id ?? "" }) })}>Remove</Button>
                )}
              </li>
            ))}
            {invited.map((p) => (
              <li key={p.id} className="p-3 text-sm text-muted-foreground">
                {p.displayName ?? p.login} · invited
              </li>
            ))}
          </ul>
          {addable.length > 0 && people.length + 1 < 20 && (
            <div className="space-y-2">
              <p className="text-sm font-medium">Add a friend</p>
              <ul aria-label="Friends to add" className="divide-y rounded-lg border [@media(min-height:500px)]:max-h-40 [@media(min-height:500px)]:overflow-y-auto">
                {addable.map((f) => (
                  <li key={f.person?.id} className="flex flex-wrap items-center justify-between gap-3 p-2 pl-3 text-sm">
                    <span className="min-w-0 break-words">{f.person?.displayName ?? f.person?.login}<AccountLabel label={f.person?.label} /></span>
                    <Button variant="ghost" size="sm" busy={running("add", f.person?.id)} aria-disabled={(act.isPending && !running("add", f.person?.id)) || undefined}
                            onClick={() => { if (!act.isPending) add(f.person?.id ?? "", personName(f.person)); }}>Add</Button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <Button variant="outline" className="h-auto min-h-9 max-w-full whitespace-normal text-destructive" onClick={() => setLeaving(true)}>Leave group</Button>
        </DialogContent>
        {guard.confirm}
      </Dialog>
      <LeaveGroupDialog open={leaving} onClose={() => setLeaving(false)} conversationId={id} meId={meId} />
    </>
  );
}

/** Leave a group (PF-2): from the group panel, or the banner about someone I blocked (PF-1). */
export function LeaveGroupDialog({ open, onClose, conversationId, meId }: { open: boolean; onClose: () => void; conversationId: string; meId?: string }) {
  const act = useGroupAction(conversationId);
  const navigate = useNavigate();
  return (
    <ConfirmDialog action="leave the group" open={open} title="Leave this group?" confirmLabel="Leave"
                   description="You won't see new messages. You can rejoin if someone invites you."
                   onClose={onClose}
                   onConfirm={() => act.mutateAsync({ kind: "remove", userId: meId ?? "" }).then(() => navigate("/messages"))} />
  );
}
