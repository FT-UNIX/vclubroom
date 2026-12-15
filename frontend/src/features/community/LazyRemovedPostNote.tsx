import { lazy, Suspense } from "react";
import { DeferredBoundary } from "@/shared/ui/deferredBoundary";
import type { RemovedPostNoteProps } from "./RemovedPostNote";

const Note = lazy(() => import("./RemovedPostNote").then((m) => ({ default: m.RemovedPostNote })));

/**
 * MO-14 (#1080): the removed-post note and its Restore load on demand: only moderators and admins ever see a removed
 * post, so Community stays within its size budget. A note that can't load is left out, with the boundary's toast (or
 * the update bar after a deploy), like ArchiveOwnClub.
 */
export function RemovedPostNote(props: RemovedPostNoteProps) {
  return <DeferredBoundary fallback={null} onFailed={() => {}}><Suspense fallback={null}><Note {...props} /></Suspense></DeferredBoundary>;
}
