import { RefreshCwIcon, XIcon } from "lucide-react";
import { draftsKept } from "@/shared/chat/placeDrafts";
import { hideUpdate, reloadForUpdate, useAppUpdate, useUnsentFiles } from "@/shared/lib/appUpdate";
import { Button } from "./button";

/**
 * UP-1 (EF-4): under the top bar when this tab's code is older than the server's, or a page's file is gone. Not a
 * dialog: the page keeps working. × only for a minor or patch release; a major one stays until Reload.
 */
export function UpdateBar() {
  const { behind, required, hidden } = useAppUpdate();
  const files = useUnsentFiles();
  const shown = behind && !hidden;
  // FUB-4: the status region is always there (mounted with the shell), so screen readers hear the sentence when it
  // comes; the visible bar with its buttons comes and goes
  // TO REVIEW: the line when drafts can't be kept (sessionStorage off or full)
  const sentence = shown ? ["Clubroom was updated. Reload to get the new version.",
    !draftsKept() ? "Text you haven't sent will be lost." : files ? "Files you haven't sent will need adding again." : ""].join(" ").trim() : "";
  return (
    <>
      <p role="status" className="sr-only">{sentence}</p>
      {shown && <Bar sentence={sentence} required={required} />}
    </>
  );
}

function Bar({ sentence, required }: { sentence: string; required: boolean }) {
  return (
    <div className="border-b bg-muted/60">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-2 py-2 pl-[max(1rem,var(--sa-left))] pr-[max(1rem,var(--sa-right))] text-sm">
        <RefreshCwIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <span aria-hidden="true" className="min-w-0 flex-1">{sentence}</span>
        <Button size="sm" variant="outline" onClick={reloadForUpdate}>Reload</Button>
        {!required && (
          <Button size="icon-sm" variant="ghost" aria-label="Dismiss" onClick={hideUpdate}><XIcon aria-hidden="true" /></Button>
        )}
      </div>
    </div>
  );
}
