import { defineLayoutGates } from "../../web/e2e/layoutGates";

/**
 * #1371: the 1.5.0 release check, against the SPA's stack. The same gates as the Next app's (web/e2e/layoutGates.ts),
 * so both apps are held to one bar.
 */
defineLayoutGates();
