import { toast } from "sonner";
import { useNavigate } from "@/shared/navigation";
import { Button } from "@/shared/ui/button";
import { type ConversationInvite, useAnswerInvite, useConversationInvites } from "./api";

/**
 * PF-2 (#1203): a group someone left asks them back instead of adding them: "Ana wants to add you back to Study 02."
 * with Join / No thanks, above the chats.
 */
export function GroupInvites() {
  const { data } = useConversationInvites();
  const answer = useAnswerInvite();
  const navigate = useNavigate();
  const invites = Array.isArray(data) ? data : [];
  if (invites.length === 0) return null;

  const reply = (invite: ConversationInvite, join: boolean) => answer.mutate({ inviteId: invite.id ?? "", join }, {
    onSuccess: (group) => {
      if (join) void navigate(`/messages/${group?.id ?? invite.conversationId}`);
    },
    onError: (error) => toast.error(error.message || "Couldn't answer. Try again."),
  });

  return (
    <ul aria-label="Invitations" className="mx-3 mb-2 space-y-2">
      {invites.map((invite) => (
        <li key={invite.id} className="rounded-lg border bg-background p-3 text-sm">
          <p>{invite.invitedBy?.displayName ?? invite.invitedBy?.login ?? "Someone"} wants to add you back to <span className="font-semibold">{invite.title || "a group"}</span>.</p>
          <div className="mt-2 flex gap-2">
            <Button size="sm" disabled={answer.isPending} onClick={() => reply(invite, true)}>Join</Button>
            <Button size="sm" variant="outline" disabled={answer.isPending} onClick={() => reply(invite, false)}>No thanks</Button>
          </div>
        </li>
      ))}
    </ul>
  );
}
