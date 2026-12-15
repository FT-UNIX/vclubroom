import { readdirSync } from "node:fs";
import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

// Every folder in src/features is a feature. Read them rather than listing them: a hand-kept list missed "support"
// (E17) and then "platform" (E19), and a feature missing from it could be deep-imported without a lint error.
const FEATURES = readdirSync(`${import.meta.dirname}/src/features`, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

// E43-S02: features use "@/shared/navigation", which each app implements (React Router here, next/navigation in web/),
// so a router import in a feature would break it in the other app. The SPA's own routing and the tests may.
const ROUTER = ["react-router", "react-router-dom"].map((name) => ({
  name,
  message: "Use '@/shared/navigation' (Link, NavLink, useNavigate, useLeaveGuard…): it works in both apps (E43-S02).",
}));

// The same for Next.js: the shared code runs in both apps, so only web/ (and its own navigation) may import "next/…".
const NEXT = { group: ["next", "next/*"], message: "Shared code runs in both apps: Next.js belongs in web/ (E43-S02)." };

const CHAT_BARREL = "The chat barrel would put every chat view in the first visit (size budget): import its module, e.g. '@/shared/chat/chatLayout'.";

// #1233 (PT-8): names in toasts and aria-labels are isolated, so a right-to-left or emoji-only name can't reorder the sentence
// TO-1 (#1586): a caught or unknown error's own text never reaches the screen; failureText()/toastError() choose the words
const RAW_ERROR_MESSAGE = "TO-1 (#1586): never show an error's .message; use failureText() or toastError() from the shared failure helpers.";
const ERR = "[property.name='message']";
const ERR_OBJ = "[object.name=/^(e|err|error|cause|failure)$/]";
const RAW_ERROR = [
  `CallExpression[callee.object.name='toast'] MemberExpression${ERR}`,
  `CallExpression[callee.name='toast'] MemberExpression${ERR}`,
  `JSXExpressionContainer > MemberExpression${ERR}${ERR_OBJ}`,
  `JSXExpressionContainer > ChainExpression > MemberExpression${ERR}${ERR_OBJ}`,
  `JSXExpressionContainer > MemberExpression${ERR}[object.type='TSAsExpression']`,
  `CallExpression[callee.name=/^set\\w*(Error|Failure|Problem)$/] > MemberExpression${ERR}`,
  `CallExpression[callee.name=/^set\\w*(Error|Failure|Problem)$/] > MemberExpression${ERR}[object.type='TSAsExpression']`,
].map((selector) => ({ selector, message: RAW_ERROR_MESSAGE }));

const BIDI = [...RAW_ERROR, {
        selector: "CallExpression[callee.object.name='toast'] TemplateLiteral > MemberExpression[property.name=/^(name|displayName|title|login)$/]",
        message: "PT-8 (#1233): a name inside a sentence goes through isolate() or personName()/clubName() from @/shared/lib/bidi.",
      },
{
        selector: "CallExpression[callee.object.name='toast'] TemplateLiteral > ChainExpression > MemberExpression[property.name=/^(name|displayName|title|login)$/]",
        message: "PT-8 (#1233): a name inside a sentence goes through isolate() or personName()/clubName() from @/shared/lib/bidi.",
      },
{
        selector: "CallExpression[callee.object.name='toast'] TemplateLiteral > LogicalExpression > MemberExpression[property.name=/^(name|displayName|title|login)$/]",
        message: "PT-8 (#1233): a name inside a sentence goes through isolate() or personName()/clubName() from @/shared/lib/bidi.",
      },
{
        selector: "CallExpression[callee.object.name='toast'] TemplateLiteral > LogicalExpression > ChainExpression > MemberExpression[property.name=/^(name|displayName|title|login)$/]",
        message: "PT-8 (#1233): a name inside a sentence goes through isolate() or personName()/clubName() from @/shared/lib/bidi.",
      },
{
        selector: "CallExpression[callee.name='toast'] TemplateLiteral > MemberExpression[property.name=/^(name|displayName|title|login)$/]",
        message: "PT-8 (#1233): a name inside a sentence goes through isolate() or personName()/clubName() from @/shared/lib/bidi.",
      },
{
        selector: "CallExpression[callee.name='toast'] TemplateLiteral > ChainExpression > MemberExpression[property.name=/^(name|displayName|title|login)$/]",
        message: "PT-8 (#1233): a name inside a sentence goes through isolate() or personName()/clubName() from @/shared/lib/bidi.",
      },
{
        selector: "CallExpression[callee.name='toast'] TemplateLiteral > LogicalExpression > MemberExpression[property.name=/^(name|displayName|title|login)$/]",
        message: "PT-8 (#1233): a name inside a sentence goes through isolate() or personName()/clubName() from @/shared/lib/bidi.",
      },
{
        selector: "CallExpression[callee.name='toast'] TemplateLiteral > LogicalExpression > ChainExpression > MemberExpression[property.name=/^(name|displayName|title|login)$/]",
        message: "PT-8 (#1233): a name inside a sentence goes through isolate() or personName()/clubName() from @/shared/lib/bidi.",
      },
{
        selector: "CallExpression[callee.name='toastError'] TemplateLiteral > MemberExpression[property.name=/^(name|displayName|title|login)$/]",
        message: "PT-8 (#1233): a name inside a sentence goes through isolate() or personName()/clubName() from @/shared/lib/bidi.",
      },
{
        selector: "CallExpression[callee.name='toastError'] TemplateLiteral > ChainExpression > MemberExpression[property.name=/^(name|displayName|title|login)$/]",
        message: "PT-8 (#1233): a name inside a sentence goes through isolate() or personName()/clubName() from @/shared/lib/bidi.",
      },
{
        selector: "CallExpression[callee.name='toastError'] TemplateLiteral > LogicalExpression > MemberExpression[property.name=/^(name|displayName|title|login)$/]",
        message: "PT-8 (#1233): a name inside a sentence goes through isolate() or personName()/clubName() from @/shared/lib/bidi.",
      },
{
        selector: "CallExpression[callee.name='toastError'] TemplateLiteral > LogicalExpression > ChainExpression > MemberExpression[property.name=/^(name|displayName|title|login)$/]",
        message: "PT-8 (#1233): a name inside a sentence goes through isolate() or personName()/clubName() from @/shared/lib/bidi.",
      },
{
        selector: "JSXAttribute:not([name.name=/^(to|key|id|href|src|className|htmlFor|aria-labelledby|aria-describedby|aria-controls|data-.+)$/]) > JSXExpressionContainer > TemplateLiteral > MemberExpression[property.name=/^(name|displayName|title|login)$/]",
        message: "PT-8 (#1233): a name inside a sentence goes through isolate() or personName()/clubName() from @/shared/lib/bidi.",
      },
{
        selector: "JSXAttribute:not([name.name=/^(to|key|id|href|src|className|htmlFor|aria-labelledby|aria-describedby|aria-controls|data-.+)$/]) > JSXExpressionContainer > TemplateLiteral > ChainExpression > MemberExpression[property.name=/^(name|displayName|title|login)$/]",
        message: "PT-8 (#1233): a name inside a sentence goes through isolate() or personName()/clubName() from @/shared/lib/bidi.",
      },
{
        // #1719 (E1233-1): a bare name too, as in title={`Block ${name}?`}, which the rtlNames test leaves to this rule
        selector: "JSXAttribute:not([name.name=/^(to|key|id|href|src|className|htmlFor|aria-labelledby|aria-describedby|aria-controls|data-.+)$/]) > JSXExpressionContainer > TemplateLiteral > Identifier[name=/^(name|displayName|clubName|channelName|spaceName|requesterName|ownerName|firstName)$/]",
        message: "PT-8 (#1233): a name inside a sentence goes through isolate() or personName()/clubName() from @/shared/lib/bidi.",
      },
{
        selector: "JSXAttribute:not([name.name=/^(to|key|id|href|src|className|htmlFor|aria-labelledby|aria-describedby|aria-controls|data-.+)$/]) > JSXExpressionContainer > TemplateLiteral > LogicalExpression > MemberExpression[property.name=/^(name|displayName|title|login)$/]",
        message: "PT-8 (#1233): a name inside a sentence goes through isolate() or personName()/clubName() from @/shared/lib/bidi.",
      },
{
        selector: "JSXAttribute:not([name.name=/^(to|key|id|href|src|className|htmlFor|aria-labelledby|aria-describedby|aria-controls|data-.+)$/]) > JSXExpressionContainer > TemplateLiteral > LogicalExpression > ChainExpression > MemberExpression[property.name=/^(name|displayName|title|login)$/]",
        message: "PT-8 (#1233): a name inside a sentence goes through isolate() or personName()/clubName() from @/shared/lib/bidi.",
      },
{
        selector: "JSXAttribute:not([name.name=/^(to|key|id|href|src|className|htmlFor|aria-labelledby|aria-describedby|aria-controls|data-.+)$/]) > JSXExpressionContainer > ConditionalExpression > TemplateLiteral > MemberExpression[property.name=/^(name|displayName|title|login)$/]",
        message: "PT-8 (#1233): a name inside a sentence goes through isolate() or personName()/clubName() from @/shared/lib/bidi.",
      },
{
        selector: "JSXAttribute:not([name.name=/^(to|key|id|href|src|className|htmlFor|aria-labelledby|aria-describedby|aria-controls|data-.+)$/]) > JSXExpressionContainer > ConditionalExpression > TemplateLiteral > ChainExpression > MemberExpression[property.name=/^(name|displayName|title|login)$/]",
        message: "PT-8 (#1233): a name inside a sentence goes through isolate() or personName()/clubName() from @/shared/lib/bidi.",
      },
{
        selector: "JSXAttribute:not([name.name=/^(to|key|id|href|src|className|htmlFor|aria-labelledby|aria-describedby|aria-controls|data-.+)$/]) > JSXExpressionContainer > ConditionalExpression > TemplateLiteral > LogicalExpression > MemberExpression[property.name=/^(name|displayName|title|login)$/]",
        message: "PT-8 (#1233): a name inside a sentence goes through isolate() or personName()/clubName() from @/shared/lib/bidi.",
      },
{
        selector: "JSXAttribute:not([name.name=/^(to|key|id|href|src|className|htmlFor|aria-labelledby|aria-describedby|aria-controls|data-.+)$/]) > JSXExpressionContainer > ConditionalExpression > TemplateLiteral > LogicalExpression > ChainExpression > MemberExpression[property.name=/^(name|displayName|title|login)$/]",
        message: "PT-8 (#1233): a name inside a sentence goes through isolate() or personName()/clubName() from @/shared/lib/bidi.",
      },
{
        selector: "Property[key.name=/^(message|action)$/] > TemplateLiteral > MemberExpression[property.name=/^(name|displayName|title|login)$/]",
        message: "PT-8 (#1233): a name inside a sentence goes through isolate() or personName()/clubName() from @/shared/lib/bidi.",
      },
{
        selector: "Property[key.name=/^(message|action)$/] > TemplateLiteral > ChainExpression > MemberExpression[property.name=/^(name|displayName|title|login)$/]",
        message: "PT-8 (#1233): a name inside a sentence goes through isolate() or personName()/clubName() from @/shared/lib/bidi.",
      },
{
        selector: "Property[key.name=/^(message|action)$/] > TemplateLiteral > LogicalExpression > MemberExpression[property.name=/^(name|displayName|title|login)$/]",
        message: "PT-8 (#1233): a name inside a sentence goes through isolate() or personName()/clubName() from @/shared/lib/bidi.",
      },
{
        selector: "Property[key.name=/^(message|action)$/] > TemplateLiteral > LogicalExpression > ChainExpression > MemberExpression[property.name=/^(name|displayName|title|login)$/]",
        message: "PT-8 (#1233): a name inside a sentence goes through isolate() or personName()/clubName() from @/shared/lib/bidi.",
      },
{
        selector: "Property[key.name='known'] > ObjectExpression > Property > TemplateLiteral > MemberExpression[property.name=/^(name|displayName|title|login)$/]",
        message: "PT-8 (#1233): a name inside a sentence goes through isolate() or personName()/clubName() from @/shared/lib/bidi.",
      },
{
        selector: "Property[key.name='known'] > ObjectExpression > Property > TemplateLiteral > ChainExpression > MemberExpression[property.name=/^(name|displayName|title|login)$/]",
        message: "PT-8 (#1233): a name inside a sentence goes through isolate() or personName()/clubName() from @/shared/lib/bidi.",
      },
{
        selector: "Property[key.name='known'] > ObjectExpression > Property > TemplateLiteral > LogicalExpression > MemberExpression[property.name=/^(name|displayName|title|login)$/]",
        message: "PT-8 (#1233): a name inside a sentence goes through isolate() or personName()/clubName() from @/shared/lib/bidi.",
      },
{
        selector: "Property[key.name='known'] > ObjectExpression > Property > TemplateLiteral > LogicalExpression > ChainExpression > MemberExpression[property.name=/^(name|displayName|title|login)$/]",
        message: "PT-8 (#1233): a name inside a sentence goes through isolate() or personName()/clubName() from @/shared/lib/bidi.",
      },
{
        selector: "CallExpression[callee.object.name='api'][callee.property.name=/^(POST|PUT|PATCH|DELETE)$/] CallExpression[callee.name=/^(isolate|personName|clubName)$/]",
        message: "PT-8: isolate() is for display only; never in what the app sends to the server.",
      },
{
        selector: "CallExpression[callee.name='emojiToken'] CallExpression[callee.name=/^(isolate|personName|clubName)$/]",
        message: "PT-8: an emoji token is a value the app sends and compares; never isolate its name.",
      }];

export default [
  { ignores: ["dist", "src/shared/api/schema.d.ts"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["src/**/*.{ts,tsx}"],
    languageOptions: { globals: globals.browser },
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
      // Features talk to each other only through their public index (mirror of Spring Modulith rules).
      // Inside a feature, use relative imports.
      "no-restricted-imports": ["error", {
        paths: ROUTER,
        patterns: [NEXT, {
          group: FEATURES.map((f) => `@/features/${f}/*`),
          message: "Import other features only via their public API: '@/features/<feature>'.",
        }],
      }],
      // E21-S01-T2: a feature's pages.ts is for the router only, so pages load with their route and not with the shell.
      "no-restricted-syntax": ["error", {
        selector: "ImportExpression[source.value=/^@\\/features\\/[^/]+\\/pages$/]",
        message: "Only src/app/router.tsx loads a feature's pages; elsewhere import from '@/features/<feature>'.",
      }, ...BIDI],
    },
  },
  {
    files: ["src/app/router.tsx"],
    rules: {
      "no-restricted-syntax": "off",
      "no-restricted-imports": ["error", {
        patterns: [{
          group: [...FEATURES.map((f) => `@/features/${f}/*`), ...FEATURES.map((f) => `!@/features/${f}/pages`)],
          message: "The router imports a feature's index, or lazily its pages ('@/features/<feature>/pages').",
        }],
      }],
    },
  },
  {
    // Plain scripts the browser runs as they are (public/theme-init.js, E43-S02)
    files: ["public/**/*.js"],
    languageOptions: { globals: globals.browser, sourceType: "script" },
  },
  {
    // Build scripts run in Node (E21-S01-T4: the size budget).
    files: ["scripts/**/*.mjs"],
    languageOptions: { globals: globals.node },
  },
  {
    // The app shell is in every first visit: it may not take the chat barrel, which carries the chat views, the
    // composer and the pickers (size budget, E58). Import the module it needs, such as "@/shared/chat/chatLayout".
    files: ["src/app/**/*.{ts,tsx}"],
    ignores: ["src/app/router.tsx"],
    rules: {
      "no-restricted-imports": ["error", {
        paths: [{ name: "@/shared/chat", message: CHAT_BARREL }, ...ROUTER],
        patterns: [NEXT, {
          group: FEATURES.map((f) => `@/features/${f}/*`),
          message: "Import other features only via their public API: '@/features/<feature>'.",
        }],
      }],
    },
  },
  {
    // shared/ must never depend on features/, nor (outside the chat) on the chat barrel, for the same reason as the shell
    files: ["src/shared/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": ["error", {
        paths: [{ name: "@/shared/chat", message: CHAT_BARREL }, ...ROUTER],
        patterns: [NEXT, { group: ["@/features/*"], message: "shared must not import features." }],
      }],
    },
  },
  {
    // The SPA's error page and entry (removed at E43-S08; router.tsx has its own block), its navigation implementation,
    // and the tests (which test the SPA)
    files: ["src/app/ErrorPage.tsx", "src/main.tsx", "src/shared/navigation/**", "src/**/*.test.{ts,tsx}"],
    rules: {
      "no-restricted-imports": ["error", {
        paths: [{ name: "@/shared/chat", message: CHAT_BARREL }],
        patterns: [{
          group: FEATURES.map((f) => `@/features/${f}/*`),
          message: "Import other features only via their public API: '@/features/<feature>'.",
        }],
      }],
    },
  },
];
