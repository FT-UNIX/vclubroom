import { RequireAuth, useMe } from "@/features/auth";
import { LandingPage } from "@/features/discovery";
import { FullPageSpinner } from "@/shared/ui/FullPageSpinner";
import { HomePage } from "./HomePage";

/**
 * `/`: members get their Home (U-07), visitors the landing page. Home is a member's page like any other, so it goes
 * through RequireAuth's gates: a forced new password, an admin's two-factor setup, the welcome. `/` is where a 42
 * login lands, and it used to skip all three (#1075).
 */
export function IndexPage() {
  const { data: me, isPending } = useMe();
  if (isPending) return <FullPageSpinner />;
  return me ? <RequireAuth><HomePage /></RequireAuth> : <LandingPage />;
}
