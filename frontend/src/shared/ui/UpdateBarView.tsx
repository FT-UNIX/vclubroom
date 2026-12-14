import { RefreshCwIcon, XIcon } from "lucide-react";
import { hideUpdate } from "@/shared/lib/appUpdate";
import { reloadForUpdate } from "@/shared/lib/useAppUpdate";
import { Button } from "./button";

/** The visible bar (UP-1), loaded when it's first needed (UpdateBar.tsx): Reload, and × unless the release is major. */
export function UpdateBarView({ sentence, required }: { sentence: string; required: boolean }) {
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
