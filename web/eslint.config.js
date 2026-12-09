import { readdirSync } from "node:fs";
import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

// The frontend's features, which this app imports through "@/features/<feature>" (plan D6): their public index only,
// as in the frontend (frontend/eslint.config.js).
const FEATURES = readdirSync(`${import.meta.dirname}/../frontend/src/features`, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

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
          group: FEATURES.map((f) => `@/features/${f}/*`),
          message: "Import a feature only via its public API: '@/features/<feature>'.",
        }],
      }],
    },
  },
  {
    // The pages' client boundaries (client/README.md) are this app's router.tsx: the only files that import a
    // feature's pages.ts, or one page module (…Page), so a route loads its own page and not its feature's others
    files: ["client/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": ["error", {
        paths: ["react-router", "react-router-dom"].map((name) => ({ name, message: "This app navigates with next/navigation, through '@/shared/navigation'." })),
        patterns: [{
          group: [...FEATURES.map((f) => `@/features/${f}/*`), ...FEATURES.map((f) => `!@/features/${f}/pages`),
                  ...FEATURES.map((f) => `!@/features/${f}/*Page`)],
          message: "Import a feature's index, its pages ('@/features/<feature>/pages') or one page ('…/<Name>Page').",
        }],
      }],
    },
  },
  {
    files: ["scripts/**/*.mjs"],
    languageOptions: { globals: globals.node },
  },
];
