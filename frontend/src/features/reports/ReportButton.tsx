import { FlagIcon } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { Button } from "@/shared/ui/button";
import type { ReportTarget } from "./api";

// The form (dialog, radios, field) loads when it first opens: a feed shows a Report button on every item (E43-S03b)
const Dialog = lazy(() => import("./ReportDialog").then((m) => ({ default: m.ReportDialog })));
/** What each kind of target is called in the button and the form. */
export const WHAT: Record<ReportTarget, string> = { POST: "post", COMMENT: "comment", MESSAGE: "message", USER: "person", DIRECT_MESSAGE: "message",
  COMMUNITY_POST: "post", ROOM_MESSAGE: "message", EMOJI: "emoji", PROFILE_PICTURE: "picture" };

/**
 * Report (E25-S02): a reason and optional details. Content in a club goes to its moderators, people to the platform's
 * admins; the reported person never learns who reported them. variant "icon" for card headers, "link" next to Edit.
 */
export function ReportButton({ targetType, targetId, variant = "link", toAdmins = false }: {
  targetType: ReportTarget; targetId: string; variant?: "link" | "icon";
  toAdmins?: boolean;                      // E39-S02: platform-level content outside clubs (a Community emoji): "Report to admins"
}) {
  const [open, setOpen] = useState(false);
  const what = WHAT[targetType];
  return (
    <>
      {variant === "icon"
        ? <Button variant="ghost" size="icon-sm" aria-label={`Report ${what}`} onClick={() => setOpen(true)}><FlagIcon /></Button>
        : <Button variant="link" size="sm" className="h-auto px-0 text-xs text-muted-foreground" onClick={() => setOpen(true)}>{toAdmins ? "Report to admins" : "Report"}</Button>}
      <ReportDialog targetType={targetType} targetId={targetId} toAdmins={toAdmins} open={open} onOpenChange={setOpen} />
    </>
  );
}

/**
 * The report form on its own, for menus that open it (E42-S02: the profile's "…" menu). It loads when it first opens
 * and then stays mounted, so closing still animates.
 */
export function ReportDialog(props: {
  targetType: ReportTarget; targetId: string; toAdmins?: boolean; open: boolean; onOpenChange: (open: boolean) => void;
}) {
  const [opened, setOpened] = useState(props.open);
  if (props.open && !opened) setOpened(true);
  if (!opened) return null;
  return <Suspense fallback={null}><Dialog {...props} /></Suspense>;
}
