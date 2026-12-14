import { toast } from "sonner";
import { writeDraft } from "./placeDrafts";

/**
 * Cancel on a reply or quote box (the design lead, #1359): the draft goes without asking. With text in it, a toast
 * ("Reply discarded.") offers Undo, which puts the text back as the draft and opens the box again; an empty box just
 * closes.
 */
export function discardDraft(place: string, text: string, words: string, { close, reopen }: { close: () => void; reopen: () => void }) {
  writeDraft(place, "");
  close();
  if (!text.trim()) return;
  toast(words, { action: { label: "Undo", onClick: () => { writeDraft(place, text); reopen(); } } });
}
