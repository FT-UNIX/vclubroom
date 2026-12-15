import { toast } from "sonner";
import { markOpened } from "./openedHere";
import { useNavigate } from "@/shared/navigation";
import { Button } from "@/shared/ui/button";
import { toastError } from "@/shared/ui/toastError";
import { type ConversationInvite, useAnswerInvite, useConversationInvites } from "./api";
import { isolate, personName } from "@/shared/lib/bidi";

/**
 * PF-2 (#1203): a group someone left invites them instead of adding them: "Ana invited you to Study 02." (F357-6)
 * with Join / No thanks, above the chats.
 */
export function GroupInvites() {
  const { data } = useConversationInvites();
  const answer = useAnswerInvite();
  const navigate = useNavigate();
  const invites = Array.isArray(data) ? data : [];
  if (invites.length === 0) return null;

  // GC-2, GC-3: one answer at a time, the pressed button busy (focus stays), a failure in our words
  const reply = (invite: ConversationInvite, join: boolean) => !answer.isPending && answer.mutate({ inviteId: invite.id ?? "", join }, {
    onSuccess: (group) => {
      if (join) { markOpened(group?.id ?? invite.conversationId); void navigate(`/messages/${group?.id ?? invite.conversationId}`); }
      else toast(`You said no thanks to ${isolate(invite.title || "the group")}.`);                       // F357-7
    },
    onError: (error) => toastError(error, "answer the invitation", { known: {
      GROUP_JOIN_NOT_ALLOWED: "You can't join this group.",
      GROUP_INVITE_NOT_FOUND: "This invitation has been answered or withdrawn.",
    } }),
  });
  const pressed = (invite: ConversationInvite, join: boolean) =>
    answer.isPending && answer.variables?.inviteId === invite.id && answer.variables?.join === join;

  return (
    <ul aria-label="Invitations" className="mx-3 mb-2 space-y-2">
      {invites.map((invite) => (
        <li key={invite.id} className="rounded-lg border bg-background p-3 text-sm">
          <p>{personName(invite.invitedBy)} invited you to <span className="font-semibold">{invite.title || "a group"}</span>.</p>
          <div className="mt-2 flex gap-2">
            <Button size="sm" busy={pressed(invite, true)} onClick={() => reply(invite, true)}>Join</Button>
            <Button size="sm" variant="outline" busy={pressed(invite, false)} onClick={() => reply(invite, false)}>No thanks</Button>
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * #1203, #349: Join / No thanks under a GROUP_INVITED notice ("Ana invited you to Study 02."), for the
 * pending invitation its link names (/messages?invite={id}); once answered (none pending with that id), nothing.
 */
export function GroupInviteActions({ link }: { link: string }) {
  const inviteId = new URL(link, "https://clubroom.invalid").searchParams.get("invite");
  const { data } = useConversationInvites();
  const answer = useAnswerInvite();
  const navigate = useNavigate();
  const invite = inviteId ? (Array.isArray(data) ? data : []).find((i) => i.id === inviteId) : undefined;
  if (!invite) return null;
  const reply = (join: boolean) => !answer.isPending && answer.mutate({ inviteId: invite.id ?? "", join }, {
    onSuccess: (group) => {
      if (join) { markOpened(group?.id ?? invite.conversationId); void navigate(`/messages/${group?.id ?? invite.conversationId}`); }
      else toast(`You said no thanks to ${isolate(invite.title || "the group")}.`);                       // F357-7
    },
    onError: (error) => toastError(error, "answer the invitation", { known: {
      GROUP_JOIN_NOT_ALLOWED: "You can't join this group.",
      GROUP_INVITE_NOT_FOUND: "This invitation has been answered or withdrawn.",
    } }),     // GC-2
  });
  const pressed = (join: boolean) => answer.isPending && answer.variables?.join === join;   // GC-3
  return (
    <div className="flex gap-2 px-3 pb-3 pl-7">
      <Button size="sm" busy={pressed(true)} onClick={() => reply(true)}>Join</Button>
      <Button size="sm" variant="outline" busy={pressed(false)} onClick={() => reply(false)}>No thanks</Button>
    </div>
  );
}
