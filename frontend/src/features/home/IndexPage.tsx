import { ServerAway, useWhoAmI } from "@/features/auth";
import { LandingPage } from "@/features/discovery";
import { FullPageSpinner } from "@/shared/ui/FullPageSpinner";
import { HomePage } from "./HomePage";

/** `/`: members get their Home (U-07), visitors the landing page. */
export function IndexPage() {
  const { me, state } = useWhoAmI();
  if (state === "loading") return <FullPageSpinner />;
  if (state === "unknown") return <ServerAway />;          // EO-2 (#1136): never the visitors' page by mistake
  return me ? <HomePage /> : <LandingPage />;
}
