import { RootPage } from "../client/root-page";
import { getMe } from "../server/session";

/**
 * `/`: members get their Home (U-07), visitors the landing page. The server knows which, so each downloads only its
 * own page's code (the SPA's IndexPage carries both). If the API didn't answer, IndexPage decides in the browser.
 * E43-S04 prerenders the landing page.
 */
export default async function Page() {
  const me = await getMe();
  return <RootPage visit={me === undefined ? "unknown" : me ? "member" : "visitor"} />;
}
