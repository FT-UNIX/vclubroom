import { XIcon } from "lucide-react";
import { dismissUpdate, useAppUpdate, useHoldsFiles } from "@/shared/lib/appUpdate";
import { Button } from "./button";

/**
 * UP-1 (#1359): one non-blocking bar under the top bar once Clubroom was updated under an open tab. Reload keeps the
 * drafts (sessionStorage, SO-1). A minor or patch update can be dismissed until the next page load; a major one can't.
 * Polite: it waits for whatever is being read out.
 */
export function UpdateBar() {
  const update = useAppUpdate();
  const files = useHoldsFiles();
  return (
    <div role="status">
      {update && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b bg-muted px-[max(1rem,var(--sa-left))] py-2 text-sm">
          <p className="flex-1">
            Clubroom was updated. Reload to get the new version.
            {files && " Files you haven't sent will need adding again."}
          </p>
          <Button size="sm" onClick={() => window.location.reload()}>Reload</Button>
          {!update.major && (
            <Button size="icon-sm" variant="ghost" aria-label="Dismiss" onClick={dismissUpdate}><XIcon aria-hidden="true" /></Button>
          )}
        </div>
      )}
    </div>
  );
}
