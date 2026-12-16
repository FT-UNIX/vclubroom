import { configure } from "@testing-library/react";
import { afterEach, beforeEach } from "vitest";
import { setPerson } from "@/shared/lib/personStorage";
import { forgetOutboxes } from "@/shared/chat/usePendingSends";
import { loadDialog } from "@/shared/ui/dialog";
import { loadDropdownMenu } from "@/shared/ui/dropdown-menu";
import { loadSelect } from "@/shared/ui/select";

// Menus, dialogs and selects load their code on first use (E43-S15). The unit tests load it up front, so a component renders
// as it did before and the tests read what it shows at once; deferred.test.tsx tests the deferring itself.
await Promise.all([loadDialog(), loadDropdownMenu(), loadSelect()]);

// Lazily loaded code (the Markdown renderer, a page) can take over the default 1 s to arrive when every job slot is
// busy, which failed findBy* at random (RulesPage, CommunityRulesPage). A passing wait still returns at once.
configure({ asyncUtilTimeout: 3000 });

// Chat places keep their outbox in memory and their drafts in sessionStorage for the tab (WA-2): each test starts afresh.
// Someone is logged in unless a test says otherwise: person-scoped storage (#1188) works as in the app
beforeEach(() => setPerson("u-test"));


afterEach(() => {
  forgetOutboxes();
  sessionStorage.clear();
});

// jsdom 31.1 added a real window.matchMedia that evaluates queries against its 1024 px window, so "(min-width: 64rem)"
// matched and a conversation sat beside the list (its name an h2, not the h1). Before 31.1 there was none, and every
// query read as false. The tests are written for that: a phone with no preferences. Pin it on every jsdom version; a
// test that needs a match stubs its own (Composer, customEmoji).
Object.defineProperty(window, "matchMedia", {
  configurable: true,
  writable: true,
  value: (query: string) => ({
    matches: false, media: query, onchange: null,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
  }),
});

// jsdom has no layout, so no scrollIntoView (HomePage's "#for-you" jump logged a TypeError in router.test).
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
