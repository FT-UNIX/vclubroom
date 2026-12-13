import { AppWindowIcon } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { EmptyState } from "@/shared/ui/EmptyState";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Skeleton } from "@/shared/ui/skeleton";
import { useState } from "react";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { useAdminApps, useTrustApp } from "./api";
import { Loading } from "@/shared/ui/Loading";
import { failedLoad } from "@/shared/ui/failedLoad";

/**
 * Admin › Apps (E31-S03): every app people registered for "Sign in with Clubroom". U-23: every app asks for
 * what it needs the same way, with people's consent; "Verified" (the trusted flag) only says admins checked the app.
 */
export function AdminAppsPage() {
  const appsQuery = useAdminApps();
  const { data: apps, isPending } = appsQuery;
  const trust = useTrustApp();
  const [verifying, setVerifying] = useState<{ id: string; name: string } | null>(null);
  return (
    <>
      <PageHeader title="Apps" level={2}
                  description="Apps people registered to log in with Clubroom. Mark an app as Verified once you've checked who runs it: people see the mark when it asks for access." />
      {/* #1064 AC-6: a failed load never reads as "No apps yet" */}
      {isPending ? <Loading label="Loading apps…"><Skeleton className="h-32" /></Loading> : failedLoad(appsQuery, "the apps") ?? (!apps?.length ? (
        <EmptyState icon={AppWindowIcon} title="No apps yet" description="Apps registered in Settings › Your apps show up here." />
      ) : (
        <ul aria-label="Apps" className="divide-y rounded-xl border">
          {apps.map(({ app }) => (
            <li key={app?.id} className="flex flex-wrap items-center justify-between gap-3 p-3 text-sm">
              <div className="min-w-0 space-y-0.5">
                <p className="font-medium">{app?.name} {app?.trusted && <Badge variant="secondary">Verified</Badge>}</p>
                <p className="break-all text-xs text-muted-foreground">{app?.clientId} · {app?.redirectUris?.join(", ")}</p>
              </div>
              <Button variant="outline" size="sm" disabled={trust.isPending}
                      onClick={() => app?.trusted
                        ? trust.mutate({ appId: app?.id ?? "", trusted: false }, {
                            onSuccess: () => toast.success(`${app?.name} isn't verified any more`),
                            onError: (e) => toast.error(e.message),
                          })
                        : setVerifying({ id: app?.id ?? "", name: app?.name ?? "" })}>
                {app?.trusted ? "Remove Verified" : "Mark as Verified"}
              </Button>
            </li>
          ))}
        </ul>
      ))}
      <ConfirmDialog action="mark the app verified" open={verifying !== null} tone="default" title={`Mark ${verifying?.name} as Verified?`}
                     description="Verified only shows people that admins checked this app. It doesn't share anything more."
                     confirmLabel="Mark as Verified" onClose={() => setVerifying(null)}
                     onConfirm={() => trust.mutateAsync({ appId: verifying?.id ?? "", trusted: true })
                       .then(() => toast.success(`${verifying?.name} is verified`))} />
    </>
  );
}
