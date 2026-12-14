import { AppsPanel, TokensPanel } from "@/features/developer";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Part } from "./Part";

export function DeveloperSettings() {
  return (
    <>
      <PageHeader section="Settings" title="Developer" description="Use the Clubroom API from your own scripts and apps." />
      <div className="space-y-10">
        <Part id="tokens" title="Tokens"><TokensPanel /></Part>
        <Part id="apps" title="Your apps"><AppsPanel /></Part>
      </div>
    </>
  );
}
