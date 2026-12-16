import { PenSquareIcon } from "lucide-react";
import { markOpened } from "./openedHere";
import { useState } from "react";
import { useNavigate } from "@/shared/navigation";
import { useFriends } from "@/features/friends";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { useStartConversation } from "./api";
import { Checkbox } from "@/shared/ui/checkbox";
import { toastError } from "@/shared/ui/toastError";

/** The most people in a group, me included (E27-S03). */
const MAX_PEOPLE = 20;

/**
 * New message (E27-S02, E27-S03): pick one friend for a direct conversation, or several for a group with an optional
 * name. Club members who accept messages are reached from their profile.
 */
export function NewMessageButton() {
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  const [noOne, setNoOne] = useState(false);                     // #1702: pressed with nobody chosen
  const [title, setTitle] = useState("");
  const { data: friends } = useFriends();
  const start = useStartConversation();
  const navigate = useNavigate();
  const list = Array.isArray(friends) ? friends : [];
  const toggle = (id: string) => {
    setNoOne(false);
    setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : c.length < MAX_PEOPLE - 1 ? [...c, id] : c));
  };
  const close = (next: boolean) => {
    setOpen(next);
    if (!next) { setChosen([]); setTitle(""); }
  };
  return (
    <>
      {/* E58-S06 (design review): an outline icon, so Send stays the one primary on screen */}
      <Button variant="outline" size="icon" aria-label="New message" title="New message" onClick={() => setOpen(true)}
              className="size-9 pointer-coarse:size-11"><PenSquareIcon aria-hidden="true" /></Button>
      <Dialog open={open} onOpenChange={close}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New message</DialogTitle>
            <DialogDescription>
              Choose a friend, or several for a group (up to {MAX_PEOPLE - 1}). To message a member of one of your clubs, open their profile.
            </DialogDescription>
          </DialogHeader>
          {list.length === 0 ? <p className="text-sm text-muted-foreground">No friends yet. You can send a friend request from someone's profile.</p> : (
            <ul id="new-message-friends" aria-label="Friends" aria-describedby={noOne ? "new-message-none" : undefined} className="divide-y rounded-lg border [@media(min-height:500px)]:max-h-72 [@media(min-height:500px)]:overflow-y-auto">
              {list.map((f) => {
                const id = f.person?.id ?? "";
                return (
                  <li key={id}>
                    <label className="flex items-center gap-3 p-3 text-sm hover:bg-accent">
                      <Checkbox checked={chosen.includes(id)} onCheckedChange={() => toggle(id)} />
                      {f.person?.displayName ?? f.person?.login}
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
          {noOne && <p id="new-message-none" role="alert" className="text-sm font-medium text-destructive-ink">Choose someone first.</p>}
          {chosen.length > 1 && (
            <Input aria-label="Group name (optional)" placeholder="Group name (optional)" maxLength={80} value={title}
                   onChange={(e) => setTitle(e.target.value)} />
          )}
          <DialogFooter>
            {/* #1702 (PT-30): pressable; with nobody chosen it says so and goes to the list */}
            <Button busy={start.isPending}
                    onClick={() => {
                      if (start.isPending) return;
                      if (chosen.length === 0) { setNoOne(true); document.querySelector<HTMLElement>("#new-message-friends [role=checkbox], #new-message-friends button")?.focus(); return; }
                      start.mutate({ userIds: chosen, title: chosen.length > 1 && title.trim() ? title.trim() : undefined }, {
                      onSuccess: (c) => { close(false); markOpened(c.id); navigate(`/messages/${c.id}`); },
                      onError: (e) => toastError(e, "start the conversation"),
                    });
                    }}>
              {chosen.length > 1 ? "Start group" : "Message"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
