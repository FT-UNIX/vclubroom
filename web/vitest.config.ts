import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vitest/config";

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// The same aliases as next.config.ts (navigation is this app's, everything else under @/ is frontend/src), plus
// next/link swapped for a link the test router understands (navigation/test-link.tsx).
export default defineConfig({
  oxc: { jsx: { runtime: "automatic" } },
  resolve: {
    alias: [
      { find: /^@\/shared\/navigation$/, replacement: at("./navigation/index.tsx") },
      { find: /^@\/shared\/navigation\/testing$/, replacement: at("./navigation/testing.tsx") },
      { find: /^@\//, replacement: at("../frontend/src/") },
      { find: /^next\/link$/, replacement: at("./navigation/test-link.tsx") },
    ],
  },
  test: {
    environment: "jsdom",
    setupFiles: ["../frontend/src/test-setup.ts"],   // menus and dialogs preloaded, as in the frontend (E43-S15)
    include: [
      "**/*.test.{ts,tsx}",
      // Features' own tests, run here on this app's navigation: proof that one copy of a feature works in both apps.
      // Each area move adds its features (E43-S03…S07).
      "../frontend/src/features/people/PeopleNavLink.test.tsx",
      "../frontend/src/features/auth/guards.test.tsx",
      "../frontend/src/features/admin/CommunityRulesPage.test.tsx",
      "../frontend/src/features/membership/JoinButton.test.tsx",
      // E43-S07: settings, the developer portal's consent, support and the admin console
      "../frontend/src/app/settings/Settings.test.tsx",
      "../frontend/src/features/developer/ConsentPage.test.tsx",
      "../frontend/src/features/support/*.test.tsx",
      "../frontend/src/features/admin/*.test.tsx",
    ],
    exclude: ["node_modules/**", ".next/**"],
  },
});
