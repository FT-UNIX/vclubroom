import { useMe } from "@/features/auth";
import { BadgeSettings } from "@/features/goals";
import { BioForm, ClubroomNameForm, ProfileLinksEditor, ProfileLookForm, ProfilePictureForm } from "@/features/profiles";
import { PageHeader } from "@/shared/ui/PageHeader";

export function ProfileSettings() {
  const { data: me } = useMe();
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
    </>
  );
}
