import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vitest/config";

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// The shared tests run on Lisbon's clock, as the frontend's do (frontend/vite.config.ts), wherever the machine is (CI
// runs UTC): PT-28's "(Lisbon time)" note shows only off it. Set before the test workers start, so they inherit it.
process.env.TZ = "Europe/Lisbon";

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
      // Every feature's tests, run here on this app's navigation too (E43 #825): proof that one copy of a feature works
      // in both apps, until the SPA goes (E43-S17)
      "../frontend/src/features/**/*.test.{ts,tsx}",
    ],
    exclude: ["node_modules/**", ".next/**"],
  },
});
