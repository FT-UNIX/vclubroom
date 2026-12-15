import { readDraft, writeDraft } from "@/shared/chat/placeDrafts";
import { keepUnsentAsDrafts } from "@/shared/chat/usePendingSends";
import { membersPageShown, onSessionEnded } from "./sessionEnded";

/**
 * The Next app's answer to an ended session (the design lead's #1436 call; the SPA keeps its in-page line): what was
 * written is saved first (drafts are already in sessionStorage; the chat outbox's unsent messages join them), then one
 * full load, so nothing of the session stays in memory. A members' page goes to Log in, which says "Your session
 * ended. Log in again to carry on." and comes back here; a public page just loads again, as anyone.
 */
export function reloadOnSessionEnd(go: { assign: (url: string) => void; reload: () => void } = window.location): () => void {
  return onSessionEnded(() => {
    keepUnsentAsDrafts(readDraft, writeDraft);
    if (!membersPageShown()) { go.reload(); return; }
    const here = window.location.pathname + window.location.search + window.location.hash;
    go.assign(`/login?ended=1&returnTo=${encodeURIComponent(here)}`);
  });
}
