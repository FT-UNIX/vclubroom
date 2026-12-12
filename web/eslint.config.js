import { existsSync, readdirSync, readFileSync } from "node:fs";
import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

// The frontend's features, which this app imports through "@/features/<feature>" (plan D6): their public index only,
// as in the frontend (frontend/eslint.config.js).
const FEATURES = readdirSync(`${import.meta.dirname}/../frontend/src/features`, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

// The modules each feature's pages.ts re-exports (`from "./ClubLayout"`): its pages and layouts, which a client
// boundary may import one at a time (E43-S05: layouts and settings tabs aren't all named …Page)
const PAGE_MODULES = FEATURES.flatMap((f) => {
  const file = `${import.meta.dirname}/../frontend/src/features/${f}/pages.ts`;
  if (!existsSync(file)) return [];
  return [...readFileSync(file, "utf8").matchAll(/from "\.\/([\w-]+)"/g)].map((m) => `@/features/${f}/${m[1]}`);
});

export default [
  { ignores: [".next", "next-env.d.ts", "public"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
      "@typescript-eslint/no-unused-vars": ["error", { ignoreRestSiblings: true }],   // { dropped, ...rest } = props
      "no-restricted-imports": ["error", {
        paths: ["react-router", "react-router-dom"].map((name) => ({ name, message: "This app navigates with next/navigation, through '@/shared/navigation'." })),
        patterns: [{
          // …/keys: a feature's query keys, without React, for server code's prefetches (E43-S05)
          group: [...FEATURES.map((f) => `@/features/${f}/*`), ...FEATURES.map((f) => `!@/features/${f}/keys`)],
          message: "Import a feature only via its public API: '@/features/<feature>', or its query keys ('…/keys').",
        }],
      }],
    },
  },
  {
    // The pages' client boundaries (client/README.md) are this app's router.tsx: the only files that import a
    // feature's pages.ts, or one module it re-exports, so a route loads its own page and not its feature's others
    files: ["client/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": ["error", {
        paths: ["react-router", "react-router-dom"].map((name) => ({ name, message: "This app navigates with next/navigation, through '@/shared/navigation'." })),
        patterns: [{
          group: [...FEATURES.map((f) => `@/features/${f}/*`), ...FEATURES.map((f) => `!@/features/${f}/pages`),
                  ...PAGE_MODULES.map((m) => `!${m}`)],
          message: "Import a feature's index, its pages ('@/features/<feature>/pages') or one module its pages.ts re-exports.",
        }],
      }],
    },
  },
  {
    files: ["scripts/**/*.mjs"],
    languageOptions: { globals: globals.node },
  },
];
