import { useState } from "react";
import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { type AuthorizedApp, useAuthorizedApps, useRevokeAuthorizedApp } from "./api";
import { consentLine } from "./scopes";
import { BadgeCheckIcon, CheckIcon } from "lucide-react";
import { useMe } from "@/features/auth";

/** Settings › Authorized apps (E20-S05): the apps you let use Clubroom as you, and taking that back. */
export function AuthorizedAppsPanel() {
  const { data: me } = useMe();
  const { data: apps } = useAuthorizedApps();
  const revoke = useRevokeAuthorizedApp();
  const [revoking, setRevoking] = useState<AuthorizedApp | null>(null);

  return (
    <div className="space-y-3 text-sm">
      <p className="text-muted-foreground">Apps you logged in to with Clubroom, and what each may do as you.</p>
      {apps?.length === 0 && <p>You haven't let any app in.</p>}
      <ul aria-label="Authorized apps" className="space-y-2">
        {apps?.map((app) => (
          <li key={app.appId} className="flex flex-wrap items-start justify-between gap-2 rounded-lg border p-3">
            <div className="space-y-1">
              <p className="font-medium">
                {app.homepageUrl
                  ? <a href={app.homepageUrl} target="_blank" rel="noopener noreferrer" className="text-link underline underline-offset-4">{app.name}</a>
                  : app.name}
                {app.verified && <span className="ml-2 inline-flex items-center gap-1 text-xs font-normal text-muted-foreground">
                  <BadgeCheckIcon aria-hidden="true" className="size-3.5 text-primary" /> Verified</span>}
              </p>
              <ul className="space-y-0.5 text-xs text-muted-foreground">
                {(app.scopes ?? []).map((scope) => consentLine(scope, me?.fortyTwoLogin)).filter(Boolean).map((line) => (
                  <li key={line} className="flex items-start gap-1.5"><CheckIcon aria-hidden="true" className="mt-0.5 size-3 shrink-0" />{line}</li>
                ))}
              </ul>
            </div>
            <Button variant="ghost" size="sm" onClick={() => setRevoking(app)}>Remove access</Button>
          </li>
        ))}
      </ul>
      <ConfirmDialog action="remove its access" open={revoking !== null} title={`Remove ${revoking?.name ?? ""}'s access?`} confirmLabel="Remove access"
                     description="It stops working as you at once. If you use it again, it asks you again."
                     onConfirm={async () => revoke.mutateAsync(revoking?.appId ?? "")}
                     onClose={() => setRevoking(null)} />
    </div>
  );
}
