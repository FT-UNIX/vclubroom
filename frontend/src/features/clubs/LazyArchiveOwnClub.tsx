import { lazy, Suspense } from "react";
import { DeferredBoundary } from "@/shared/ui/deferredBoundary";
import type { Club } from "./api";

const Card = lazy(() => import("./ArchiveOwnClub").then((m) => ({ default: m.ArchiveOwnClub })));

/**
 * CM2-11 (#1393): Settings › Ownership's archive card, loaded when that card shows. The clubs feature's index is read
 * by Home and Community too, so the card, its confirm and the archive code stay out of their first load (the Next
 * size budget); a card that can't load is left out, with the boundary's toast.
 */
export function ArchiveOwnClub({ club }: { club: Club }) {
  return <DeferredBoundary fallback={null} onFailed={() => {}}><Suspense fallback={null}><Card club={club} /></Suspense></DeferredBoundary>;
}
