import { RefreshCwIcon, XIcon } from "lucide-react";
import { hideUpdate, reloadForUpdate, useAppUpdate, useUnsentFiles } from "@/shared/lib/appUpdate";
import { Button } from "./button";

/**
 * UP-1 (EF-4): under the top bar when this tab's code is older than the server's, or a page's file is gone. Not a
 * dialog: the page keeps working. × only for a minor or patch release; a major one stays until Reload.
 */
export function UpdateBar() {
  const { behind, required, hidden } = useAppUpdate();
  const files = useUnsentFiles();
  if (!behind || hidden) return null;
  return (
    <div role="status" className="border-b bg-muted/60">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-2 py-2 pl-[max(1rem,var(--sa-left))] pr-[max(1rem,var(--sa-right))] text-sm">
        <RefreshCwIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1">
          Clubroom was updated. Reload to get the new version.{files && " Files you haven't sent will need adding again."}
        </span>
        <Button size="sm" variant="outline" onClick={reloadForUpdate}>Reload</Button>
        {!required && (
          <Button size="icon-sm" variant="ghost" aria-label="Dismiss" onClick={hideUpdate}><XIcon aria-hidden="true" /></Button>
        )}
      </div>
    </div>
  );
}
