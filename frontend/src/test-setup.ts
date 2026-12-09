import { loadDialog } from "@/shared/ui/dialog";
import { loadDropdownMenu } from "@/shared/ui/dropdown-menu";
import { loadSelect } from "@/shared/ui/select";

// Menus, dialogs and selects load their code on first use (E43-S15). The unit tests load it up front, so a component renders
// as it did before and the tests read what it shows at once; deferred.test.tsx tests the deferring itself.
await Promise.all([loadDialog(), loadDropdownMenu(), loadSelect()]);
