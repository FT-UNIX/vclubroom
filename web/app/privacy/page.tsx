import { PrivacyPage } from "../../client/privacy";
import { pageMetadata } from "../../server/metadata";

export const metadata = pageMetadata("Privacy", "What Clubroom keeps about you, why, who sees it, for how long, and your rights.");

/** /privacy (#1593, PA-2): the same page as the app's; its text is part of the build, so it needs no data. */
export default function Page() {
  return <PrivacyPage />;
}
