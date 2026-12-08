import { lazy, Suspense } from "react";
import { useMyInvitations } from "./api";

const List = lazy(() => import("./OwnershipInvitationsList").then((m) => ({ default: m.OwnershipInvitationsList })));

/**
 * Above every page for logged-in people (E13-S01): asks whether ownership invitations wait, and loads the list that
 * answers them only when one does, which is rare (E21-S02: not part of everyone's first visit).
 */
export function OwnershipInvitations() {
  const { data: invitations } = useMyInvitations();
  if (!invitations?.length) return null;
  return <Suspense fallback={null}><List /></Suspense>;
}
