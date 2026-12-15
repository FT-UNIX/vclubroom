import { Link, Navigate, useLocation } from "@/shared/navigation";
import { useMe } from "@/features/auth";
import { MessagingSettingsForm, TypingSettingForm } from "@/features/conversations";
import { ActivitySharingForm } from "@/features/feed";
import { FollowPrivacyForm } from "@/features/friends";
import { BlockedPeople } from "@/features/profiles";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Part } from "./Part";

/** E59-S04: only switches, and the people you blocked. Friends and requests moved to People (/people). */
export function PrivacySettings() {
  const { data: me } = useMe();
  const { hash } = useLocation();
  // Friend-request notifications and emails sent before E59-S04 link here
  if (hash === "#friends") return <Navigate to="/people/requests" replace />;
  return (
    <>
      <PageHeader section="Settings" title="Privacy" description="Who can reach you, and what you share." />
      {/* A transition note for 1.5.x, removed in 1.6.0 (#681). The #friends redirect above stays. */}
      <p className="mb-8 text-sm text-muted-foreground">
        Your friends and requests are now in <Link to="/people" className="text-link font-medium underline underline-offset-4">People</Link>.
      </p>
      <div className="space-y-10">
        <Part id="activity" title="Activity"><ActivitySharingForm /></Part>
        <Part id="messaging" title="Messages"><MessagingSettingsForm /><TypingSettingForm /></Part>
        {me?.login && <Part id="followers" title="Followers"><FollowPrivacyForm login={me.login} /></Part>}
        <Part id="blocked" title="Blocked people"><BlockedPeople /></Part>
      </div>
    </>
  );
}
