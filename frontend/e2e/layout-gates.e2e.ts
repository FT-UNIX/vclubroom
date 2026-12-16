import { defineLayoutGates } from "../../web/e2e/layoutGates";

/**
 * #1371: the 1.5.0 release check, against the SPA's stack. The same gates as the Next app's (web/e2e/layoutGates.ts),
 * so both apps are held to one bar.
 */
// The SPA asks who's signed in (GET /api/me) on every page, and a signed-out visitor's 401 is logged by Chromium as a
// failed resource: expected here, so the gates let it pass (#1812's CI run). The Next app's run allows nothing.
defineLayoutGates({ allowedConsole: [/the server responded with a status of 401/] });
