import { onDemand } from "@/shared/ui/onDemand";
import { useMyInvitations } from "./api";

// LZ-6 (#1697): a list that can't load is left out (it's above every page)
const List = onDemand(() => import("./OwnershipInvitationsList").then((m) => m.OwnershipInvitationsList));

/**
 * Above every page for logged-in people (E13-S01): asks whether ownership invitations wait, and loads the list that
 * answers them only when one does, which is rare (E21-S02: not part of everyone's first visit).
 */
export function OwnershipInvitations() {
  const { data: invitations } = useMyInvitations();
  if (!invitations?.length) return null;
  return <List />;
}
