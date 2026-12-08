import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Link, Navigate, useLocation } from "react-router";
import { api } from "@/shared/api/client";
import { PasswordForm, SignInMethodsCard, TwoFactorPanel, useMe } from "@/features/auth";
import { CalendarFeedPanel } from "@/features/calendar";
import { MessagingSettingsForm, TypingSettingForm } from "@/features/conversations";
import { AppsPanel, AuthorizedAppsPanel, TokensPanel } from "@/features/developer";
import { ActivitySharingForm } from "@/features/feed";
import { FollowPrivacyForm } from "@/features/friends";
import { PreferencesForm } from "@/features/notifications";
import { BusyBanner } from "@/features/presence";
import { BioForm, BlockedPeople, ClubroomNameForm, ProfileLinksEditor, ProfileLookForm, ProfilePictureForm } from "@/features/profiles";
import { setPlayAnimatedEmoji, usePlayAnimatedEmoji } from "@/shared/lib/playAnimatedEmoji";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Switch } from "@/shared/ui/switch";
import { BadgeSettings } from "@/features/goals";
import { ThemeToggle } from "@/shared/ui/ThemeToggle";

/** One part of a Settings page; `id` keeps deep links (/settings/privacy#blocked) working. */
function Part({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-heading`} className="scroll-mt-20 space-y-3">
      <h2 id={`${id}-heading`} className="text-lg font-bold">{title}</h2>
      {children}
    </section>
  );
}

export function ProfileSettings() {
  const { data: me } = useMe();
  return (
    <>
      <PageHeader title="Profile" description="What people see on your profile page." />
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

/** E59-S04: only switches, and the people you blocked. Friends and requests moved to People (/people). */
export function PrivacySettings() {
  const { data: me } = useMe();
  const { hash } = useLocation();
  // Friend-request notifications and emails sent before E59-S04 link here
  if (hash === "#friends") return <Navigate to="/people/requests" replace />;
  return (
    <>
      <PageHeader title="Privacy" description="Who can reach you, and what you share." />
      {/* A transition note for 1.5.x, removed in 1.6.0 (#681). The #friends redirect above stays. */}
      <p className="mb-8 text-sm text-muted-foreground">
        Your friends and requests are now in <Link to="/people" className="font-medium text-foreground underline underline-offset-4">People</Link>.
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

export function NotificationSettings() {
  return (
    <>
      <PageHeader title="Notifications" description="Where each kind of news reaches you. Saved as you go." />
      <BusyBanner />
      <PreferencesForm />
    </>
  );
}

/** E39-S02: clubs' animated emoji play, or show their first frame until hovered. Defaults to off under reduced motion. */
function AnimatedEmojiSetting() {
  const on = usePlayAnimatedEmoji();
  return (
    <div className="flex max-w-xl items-start justify-between gap-4">
      <div>
        <p id="play-animated-emoji" className="text-sm font-medium">Play animated emoji</p>
        <p className="text-sm text-muted-foreground">When off, animated emoji show still and play when you hover over or focus them.</p>
      </div>
      <Switch aria-labelledby="play-animated-emoji" checked={on} onCheckedChange={(value) => setPlayAnimatedEmoji(value)} />
    </div>
  );
}

export function AppearanceSettings() {
  return (
    <>
      <PageHeader title="Appearance" />
      <div className="space-y-8">
        <ThemeToggle />
        <AnimatedEmojiSetting />
      </div>
    </>
  );
}

/** Changing a password, for accounts that have one (E37-S01: 42 accounts too, once they set one). */
function PasswordPart() {
  const { data } = useQuery({ queryKey: ["sign-in-methods"], queryFn: async () => (await api.GET("/api/me/sign-in-methods")).data });
  if (!data?.passwordSet) return null;
  return <Part id="password" title="Change password"><PasswordForm /></Part>;
}

export function SecuritySettings() {
  return (
    <>
      <PageHeader title="Account and security" />
      <div className="space-y-10">
        <Part id="sign-in-methods" title="Sign-in methods"><SignInMethodsCard /></Part>
        <Part id="two-factor" title="Two-factor sign-in"><TwoFactorPanel /></Part>
        <PasswordPart />
      </div>
    </>
  );
}

export function CalendarSettings() {
  return (
    <>
      <PageHeader title="Calendar" />
      <CalendarFeedPanel />
    </>
  );
}

export function ConnectedAppsSettings() {
  return (
    <>
      <PageHeader title="Connected apps" description="Apps you allowed to use your account. Remove one to cut its access." />
      <AuthorizedAppsPanel />
    </>
  );
}

export function DeveloperSettings() {
  return (
    <>
      <PageHeader title="Developer" description="Use the Virtual Clubroom API from your own scripts and apps." />
      <div className="space-y-10">
        <Part id="tokens" title="Tokens"><TokensPanel /></Part>
        <Part id="apps" title="Your apps"><AppsPanel /></Part>
      </div>
    </>
  );
}
