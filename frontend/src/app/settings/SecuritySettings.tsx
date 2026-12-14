import { useQuery } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import { PasswordForm, SessionsCard, SignInMethodsCard, TwoFactorPanel } from "@/features/auth";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Part } from "./Part";

/** Changing a password, for accounts that have one (E37-S01: 42 accounts too, once they set one). */
function PasswordPart() {
  const { data } = useQuery({ queryKey: ["sign-in-methods"], queryFn: async () => (await api.GET("/api/me/sign-in-methods")).data });
  if (!data?.passwordSet) return null;
  return <Part id="password" title="Change password"><PasswordForm /></Part>;
}

export function SecuritySettings() {
  return (
    <>
      <PageHeader section="Settings" title="Account and security" />
      <div className="space-y-10">
        <Part id="sign-in-methods" title="How you log in"><SignInMethodsCard /></Part>
        <Part id="two-factor" title="Two-factor login"><TwoFactorPanel /></Part>
        <PasswordPart />
        <Part id="sessions" title="Your sessions"><SessionsCard /></Part>
      </div>
    </>
  );
}
