import { toast } from "sonner";
import { sessionEndReason } from "@/shared/lib/sessionEnded";
import { readDraft, writeDraft } from "@/shared/chat/placeDrafts";
import { keepUnsentAsDrafts } from "@/shared/chat/usePendingSends";

/**
 * Log in after the session ended (EF-1, #1221): a full load of the Log in page with the reason and the way back here
 * (F351-3: the place on the page too), so nothing of the ended session stays in memory.
 */
export function logInAgain(here: { pathname: string; search: string; hash: string }) {
  toast.dismiss();
  keepUnsentAsDrafts(readDraft, writeDraft);                  // #1436: "Your drafts are kept" holds for unsent messages too
  const back = encodeURIComponent(here.pathname + here.search + here.hash);
  window.location.assign(`/login?ended=${sessionEndReason() === "update" ? "update" : "1"}&returnTo=${back}`);   // RD-2
}
