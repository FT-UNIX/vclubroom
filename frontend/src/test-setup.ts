import { configure } from "@testing-library/react";
import { loadDialog } from "@/shared/ui/dialog";
import { loadDropdownMenu } from "@/shared/ui/dropdown-menu";
import { loadSelect } from "@/shared/ui/select";

// Menus, dialogs and selects load their code on first use (E43-S15). The unit tests load it up front, so a component renders
// as it did before and the tests read what it shows at once; deferred.test.tsx tests the deferring itself.
await Promise.all([loadDialog(), loadDropdownMenu(), loadSelect()]);

// Lazily loaded code (the Markdown renderer, a page) can take over the default 1 s to arrive when every job slot is
// busy, which failed findBy* at random (RulesPage, CommunityRulesPage). A passing wait still returns at once.
configure({ asyncUtilTimeout: 3000 });
