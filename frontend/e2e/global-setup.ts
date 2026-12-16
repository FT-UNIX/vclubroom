import type { FullConfig } from "@playwright/test";
import { ADMIN, sessionAs } from "./session";

/**
 * #1813 (found by #844's CI runs): the stack's bootstrap admin starts at "Set up your admin account" (adminSetup
 * ACCOUNT: their own name, email and password, FR-E1). Until that's done every page they open shows that screen, so the
 * suites that sign in as the admin (the forced-colors checks, the layout gates' member pages) never saw the page they
 * meant to check. Done once here, before any test, through the same call the screen makes; the workers start after
 * this and take the new password from the environment. A stack whose admin already did it is left as it is.
 */
export default async function globalSetup(config: FullConfig) {
  const baseURL = config.projects[0]?.use.baseURL ?? process.env.E2E_BASE_URL ?? "http://localhost:8080";
  const admin = await sessionAs(baseURL, ADMIN.username, ADMIN.password);
  const me = (await (await admin.api.get("/api/me")).json()) as { adminSetup?: string };
  if (me.adminSetup === "ACCOUNT") {
    const chosen = `${ADMIN.password}-e2e`;
    await admin.send("PUT", "/api/me/admin-setup", { displayName: "E2E Admin", email: "e2e-admin@example.com", newPassword: chosen });
    process.env.E2E_ADMIN_PASSWORD = chosen;            // read by every suite's ADMIN when its worker starts
  }
  await admin.api.dispose();
}
