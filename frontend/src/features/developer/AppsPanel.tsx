import { CopyIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { Input } from "@/shared/ui/input";
import { useOrigin } from "@/shared/lib/useOrigin";
import { type App, type RegisteredApp, useApps, useDeleteApp, useNewAppSecret } from "./api";
import { AppDialog } from "./AppDialog";
import { failedLoad } from "@/shared/ui/failedLoad";
import { Skeleton } from "@/shared/ui/skeleton";
import { copyText } from "@/shared/lib/copyText";
import { isolate } from "@/shared/lib/bidi";

/** Apps per person (backend OAuthAppService.MAX_APPS), like 42's intra. */
export const MAX_APPS = 3;


/**
 * Settings › Your apps (E20-S04): OAuth apps you registered, so other students sign in to them with Clubroom.
 * A confidential app's secret is shown once, when registered or renewed.
 */
export function AppsPanel() {
  const origin = useOrigin();                       // the discovery address, once in the browser (E43-S07)
  const appsQuery = useApps();
  const { data: apps } = appsQuery;
  // LS-2 (#1573): loading and a failed load never read as "No apps yet.", nor offer a new app
  const loaded = !appsQuery.isPending && !appsQuery.isError;
  const newSecret = useNewAppSecret();
  const remove = useDeleteApp();
  const [editing, setEditing] = useState<App | "new" | null>(null);
  const [secret, setSecret] = useState<RegisteredApp | null>(null);
  const [renewing, setRenewing] = useState<App | null>(null);
  const [deleting, setDeleting] = useState<App | null>(null);
  const full = (apps?.length ?? 0) >= MAX_APPS;

  return (
    <div className="space-y-3 text-sm">
      <p className="text-muted-foreground">
        Build an app other students log in to with their Clubroom account (OAuth 2, authorization code with PKCE).
        It asks them for the scopes it needs, and they can take its access back at any time.
      </p>
      <p className="text-muted-foreground">
        To offer “Log in with Clubroom”, ask for <code>openid</code> too (OpenID Connect): with PKCE and a
        nonce, the token response includes an ID token with the person's id, Clubroom name and name. Discovery:{" "}
        <code>{origin}/.well-known/openid-configuration</code>. Add <code>clubs:roles</code> to learn,
        if they allow it, their clubs: a <code>clubs</code> claim with each club's <code>slug</code>, <code>owner</code>,
        <code>permissions</code> (from their roles) and <code>roles</code> (role names).
      </p>
      {secret && (
        <div className="space-y-2 rounded-lg border p-3">
          <p className="font-medium">The client secret of “{isolate(secret.app?.name)}”. Copy it now: it won't be shown again.</p>
          <div className="flex gap-2">
            <Input id="client-secret" aria-label="Client secret" readOnly value={secret.clientSecret ?? ""} className="font-mono text-base sm:pointer-fine:text-xs"
                   onFocus={(e) => e.target.select()} />
            <Button variant="outline" onClick={() => void copyText(secret.clientSecret ?? "", "Secret", { select: "client-secret" })}><CopyIcon aria-hidden="true" /> Copy</Button>
          </div>
          <p className="text-muted-foreground">Keep it on your server only, never in a browser or a mobile app.</p>
        </div>
      )}
      {appsQuery.isPending ? <div className="space-y-2" aria-hidden="true"><Skeleton className="h-16" /><Skeleton className="h-16" /></div> : failedLoad(appsQuery, "your apps", { compact: true })}
      {loaded && apps?.length === 0 && <p>No apps yet.</p>}
      <ul aria-label="Your apps" className="space-y-2">
        {apps?.map((app) => (
          <li key={app.id} className="space-y-2 rounded-lg border p-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <p className="flex flex-wrap items-center gap-2 font-medium">
                {app.name}
                <Badge variant="outline">{app.confidential ? "Confidential" : "Public"}</Badge>
              </p>
              <div className="flex flex-wrap gap-1">
                <Button variant="ghost" size="sm" onClick={() => setEditing(app)}>Edit</Button>
                {app.confidential && <Button variant="ghost" size="sm" onClick={() => setRenewing(app)}>New secret</Button>}
                <Button variant="outline" size="sm" onClick={() => setDeleting(app)}>Delete…</Button>
              </div>
            </div>
            {app.description && <p dir="auto" className="text-muted-foreground">{app.description}</p>}
            <p className="flex flex-wrap items-center gap-2 text-xs">
              Client ID <code id={`client-id-${app.id}`} className="min-w-0 rounded bg-muted px-1 wrap-anywhere">{app.clientId}</code>
              <Button variant="ghost" size="sm" aria-label={`Copy the client ID of ${isolate(app.name)}`} onClick={() => void copyText(app.clientId ?? "", "Client ID", { select: `client-id-${app.id}` })}>
                <CopyIcon aria-hidden="true" />
              </Button>
            </p>
            <p className="text-xs text-muted-foreground wrap-anywhere">Redirects to {(app.redirectUris ?? []).join(", ")}</p>
          </li>
        ))}
      </ul>
      {loaded && <Button disabled={full} onClick={() => setEditing("new")}><PlusIcon aria-hidden="true" /> Register an app</Button>}
      {full && <p className="text-muted-foreground">You have {MAX_APPS} apps: delete one to register another.</p>}
      {editing && (
        <AppDialog app={editing === "new" ? undefined : editing} onClose={() => setEditing(null)}
                   onRegistered={(registered) => {
                     setEditing(null);
                     setSecret(registered.clientSecret ? registered : null);
                   }} />
      )}
      <ConfirmDialog action="make a new secret" open={renewing !== null} tone="default" title={`A new secret for ${isolate(renewing?.name ?? "")}?`} confirmLabel="New secret"
                     description="The current secret stops working at once: put the new one on your server straight away."
                     onConfirm={async () => setSecret(await newSecret.mutateAsync(renewing?.id ?? ""))}
                     onClose={() => setRenewing(null)} />
      <ConfirmDialog action="delete the app" open={deleting !== null} title={`Delete ${isolate(deleting?.name ?? "")}?`} confirmLabel="Delete"
                     description="Nobody can log in to it any more, and everyone's access through it ends. This can't be undone."
                     onConfirm={async () => {
                       await remove.mutateAsync(deleting?.id ?? "");
                       if (secret?.app?.id === deleting?.id) setSecret(null);
                     }}
                     onClose={() => setDeleting(null)} />
    </div>
  );
}
