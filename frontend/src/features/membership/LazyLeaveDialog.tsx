import { lazyDialog } from "@/shared/ui/lazyDialog";

// #1556: "Leave club" opens it, so it loads then (or when the Member menu is pointed at or focused), not with the club
export const { Dialog: LeaveDialog, preload: preloadLeaveDialog, useLoading: useLeaveDialogLoading } =
  lazyDialog(() => import("./LeaveDialog").then((m) => m.LeaveDialog));
