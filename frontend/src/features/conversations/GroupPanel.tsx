import { UsersIcon } from "lucide-react";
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
import { useUndoable } from "@/shared/ui/useUndoable";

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
  const [pickerKey, setPickerKey] = useState(0);
  const act = useGroupAction(id);
  const undo = useUndoable();                        // DC-1: removing a person or the picture goes at once, with Undo
  const { data: friends } = useFriends();
  const navigate = useNavigate();
  const people = (conversation.people ?? []).filter((p) => !undo.isHidden(`person:${p.id}`));
  const inIt = new Set((conversation.people ?? []).map((p) => p.id));     // someone waiting to be removed isn't addable yet
  const addable = (Array.isArray(friends) ? friends : []).filter((f) => f.person?.id && !inIt.has(f.person.id));
  const creator = !!meId && conversation.createdBy === meId;
  const run = (action: Parameters<typeof act.mutate>[0], done: string) =>
    act.mutate(action, { onSuccess: () => toast.success(done), onError: (e) => toastError(e, "change the group") });

  return (
    <>
      {trigger ? trigger(() => setOpen(true))
        : <Button variant="outline" size="sm" onClick={() => setOpen(true)}><UsersIcon aria-hidden="true" /> People ({people.length + 1})</Button>}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>About this group</DialogTitle>
            <DialogDescription>Everyone in it sees changes here. New people see the conversation from when they're added.</DialogDescription>
          </DialogHeader>
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); run({ kind: "rename", title }, "Group renamed."); }}>
            <Input aria-label="Group name" placeholder="Group name" maxLength={80} value={title} onChange={(e) => setTitle(e.target.value)} />
            <Button type="submit" variant="outline" disabled={act.isPending || title === (conversation.title ?? "")}>Rename</Button>
          </form>
          <form className="space-y-2" onSubmit={(e) => {
            e.preventDefault();
            if (textLength(description) > 200) { setLong(true); document.getElementById("group-description")?.focus(); return; }   // FM-1
            run({ kind: "describe", description }, description.trim() ? "Description saved." : "Description removed.");
          }}>
            {/* FM-1 (#1355): no maxLength, so a pasted description isn't cut; the shared counter replaces the old n/200 */}
            <Textarea id="group-description" aria-label="Description" placeholder="What's this group for?" rows={2} className="resize-none"
                      value={description} onChange={(e) => setDescription(e.target.value)}
                      aria-invalid={(long && textLength(description) > 200) || undefined}
                      aria-describedby={[counterShown(textLength(description), 200) && "group-description-count", long && textLength(description) > 200 && "group-description-error"].filter(Boolean).join(" ") || undefined} />
            {long && textLength(description) > 200 && <span id="group-description-error" className="text-xs font-medium text-destructive-ink">{overLimitError(textLength(description), 200)}</span>}
            <div className="flex items-center justify-between gap-2">
              <CharacterCount id="group-description-count" length={textLength(description)} limit={200} />
              <Button type="submit" variant="outline" size="sm" className="ml-auto" disabled={act.isPending || description === (conversation.description ?? "")}>Save description</Button>
            </div>
          </form>
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Picture</legend>
            {conversation.picture?.url && !undo.isHidden("picture") && (
              <div className="flex items-center gap-3">
                <img src={conversation.picture.url} alt="The group's current picture" className="size-12 rounded-lg object-cover" />
                <Button type="button" variant="outline" size="sm" disabled={act.isPending}
                        onClick={() => undo.run("picture", { message: "Picture removed.", action: "remove the picture",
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
              <li key={p.id} className="flex items-center justify-between gap-3 p-3 text-sm">
                <span>
                  <PersonLink login={p.login} name={p.displayName ?? p.login} /><AccountLabel label={p.label} />
                  {p.id === conversation.createdBy && <span className="text-muted-foreground"> · started it</span>}
                </span>
                {creator && (
                  <Button variant="ghost" size="sm" disabled={act.isPending}
                          onClick={() => undo.run(`person:${p.id}`, { message: `${p.displayName ?? p.login} was removed.`, action: `remove ${p.displayName ?? p.login}`,
                            commit: () => act.mutateAsync({ kind: "remove", userId: p.id ?? "" }) })}>Remove</Button>
                )}
              </li>
            ))}
          </ul>
          {addable.length > 0 && people.length + 1 < 20 && (
            <div className="space-y-2">
              <p className="text-sm font-medium">Add a friend</p>
              <ul aria-label="Friends to add" className="divide-y rounded-lg border [@media(min-height:500px)]:max-h-40 [@media(min-height:500px)]:overflow-y-auto">
                {addable.map((f) => (
                  <li key={f.person?.id} className="flex items-center justify-between gap-3 p-2 pl-3 text-sm">
                    <span>{f.person?.displayName ?? f.person?.login}<AccountLabel label={f.person?.label} /></span>
                    <Button variant="ghost" size="sm" disabled={act.isPending}
                            onClick={() => run({ kind: "add", userId: f.person?.id ?? "" }, `${f.person?.displayName ?? "They"} joined.`)}>Add</Button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <Button variant="outline" className="text-destructive" onClick={() => setLeaving(true)}>Leave group</Button>
        </DialogContent>
      </Dialog>
      <ConfirmDialog action="leave the group" open={leaving} title="Leave this group?" confirmLabel="Leave"
                     description="You won't see new messages. Someone in it can add you again."
                     onClose={() => setLeaving(false)}
                     onConfirm={() => act.mutateAsync({ kind: "remove", userId: meId ?? "" }).then(() => navigate("/messages"))} />
    </>
  );
}
