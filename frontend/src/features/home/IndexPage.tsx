import { RequireAuth, ServerAway, useWhoAmI } from "@/features/auth";
import { LandingPage } from "@/features/discovery";
import { FullPageSpinner } from "@/shared/ui/FullPageSpinner";
import { HomePage } from "./HomePage";

/**
 * `/`: members get their Home (U-07), visitors the landing page. Home is a member's page like any other, so it goes
 * through RequireAuth's gates: a forced new password, an admin's two-factor setup, the welcome. `/` is where a 42
 * login lands, and it used to skip all three (#1075).
 */
export function IndexPage() {
  const { me, state } = useWhoAmI();
  if (state === "loading") return <FullPageSpinner />;
  if (state === "unknown") return <ServerAway />;          // EO-2 (#1136): never the visitors' page by mistake
  return me ? <RequireAuth><HomePage /></RequireAuth> : <LandingPage />;
}
