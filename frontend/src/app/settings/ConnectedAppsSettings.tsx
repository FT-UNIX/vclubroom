import { AuthorizedAppsPanel } from "@/features/developer";
import { PageHeader } from "@/shared/ui/PageHeader";

export function ConnectedAppsSettings() {
  return (
    <>
      <PageHeader section="Settings" title="Connected apps" description="Apps you allowed to use your account. Remove one to cut its access." />
      <AuthorizedAppsPanel />
    </>
  );
}
