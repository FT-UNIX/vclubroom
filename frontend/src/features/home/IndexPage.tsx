import { RequireAuth, ServerAway, useWhoAmI } from "@/features/auth";
import { LandingPage } from "@/features/discovery";
import { FullPageSpinner } from "@/shared/ui/FullPageSpinner";
import { Navigate, useSearchParams } from "@/shared/navigation";
import { rememberedLogin } from "@/shared/lib/sessionTabs";
import { HomePage } from "./HomePage";
import { endedByUpdateOnArrival } from "@/shared/lib/sessionEnded";

/**
 * `/`: members get their Home (U-07), visitors the landing page. Home is a member's page like any other, so it goes
 * through RequireAuth's gates: a forced new password, an admin's two-factor setup, the welcome. `/` is where a 42
 * login lands, and it used to skip all three (#1075).
 */
export function IndexPage() {
  const { me, state } = useWhoAmI();
  const [params] = useSearchParams();
  if (state === "loading") return <FullPageSpinner />;
  if (state === "unknown") return <ServerAway />;          // EO-2 (#1136): never the visitors' page by mistake
  // RD-3 (#1236, UD-4): the installed app (start_url /?source=app) opens on Log in when its session has ended, never
  // on the visitors' landing page
  // SWW-2 (#1611): a login the 1.5.0 cut ended goes to Log in with why, before anything else
  if (!me && endedByUpdateOnArrival()) return <Navigate to="/login?ended=update" replace />;
  // R1236-2: decided from what the device knew when the app loaded, before /api/me said nobody
  if (!me && params.get("source") === "app") return <Navigate to={rememberedLogin() ? "/login?ended=1" : "/login?from=app"} replace />;
  return me ? <RequireAuth><HomePage /></RequireAuth> : <LandingPage />;
}
