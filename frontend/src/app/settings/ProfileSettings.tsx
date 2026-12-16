import { useMe } from "@/features/auth";
import { hasUnsavedForm } from "@/shared/lib/unsaved";
import { useLeaveConfirm } from "@/shared/ui/LeaveConfirm";
import { BadgeSettings } from "@/features/goals";
import { BioForm, ClubroomNameForm, ProfileLinksEditor, ProfileLookForm, ProfilePictureForm } from "@/features/profiles";
import { PageHeader } from "@/shared/ui/PageHeader";

export function ProfileSettings() {
  const { data: me } = useMe();
  // IV17-3 (#1385, PT-33): one guard for the page's forms (the router holds one): any of them with changes asks first
  const leave = useLeaveConfirm(hasUnsavedForm, "What you changed on your profile won't be saved.");
  return (
    <>
      <PageHeader section="Settings" title="Profile" description="What people see on your profile page." />
      {me?.login && (
        <div className="space-y-8">
          <ProfilePictureForm />
          <ClubroomNameForm />
          <BioForm login={me.login} />
          {me.id && <ProfileLookForm userId={me.id} />}
          {me.id && <ProfileLinksEditor userId={me.id} />}
          {me.id && <BadgeSettings userId={me.id} />}
        </div>
      )}
      {leave.confirm}
    </>
  );
}
