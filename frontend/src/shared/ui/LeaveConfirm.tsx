import { useRef } from "react";
import { useLeaveGuard, useLocation } from "@/shared/navigation";
import { Button } from "./button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./dialog";

/**
 * IV17-3 (#1385, PT-33): leaving a page with unsaved changes asks "Leave without saving?" (Keep editing, which has the
 * focus, or Leave), with a line naming what goes; closing or reloading the tab gets the browser's own question. `dirty`
 * is asked at the moment of leaving. A form that navigates once it has saved calls `allow()` first. One per page: the
 * router holds one at a time (a page of several forms asks hasUnsavedForm).
 */
export function useLeaveConfirm(dirty: () => boolean, line: string,
                                /** A place's own words, where its spec has them (HR-3: "Discard this request?", Discard). */
                                words: { title?: string; leave?: string; onLeave?: () => void } = {}) {
  const { pathname } = useLocation();
  const allowed = useRef(false);
  const blocker = useLeaveGuard((next) => !allowed.current && dirty() && (!next || next.pathname !== pathname));
  const keep = useRef<HTMLButtonElement>(null);
  return {
    allow: () => { allowed.current = true; },
    confirm: (
      <Dialog open={blocker.blocked} onOpenChange={(open) => { if (!open) blocker.stay(); }}>
        <DialogContent showCloseButton={false} initialFocus={keep}>
          <DialogHeader>
            <DialogTitle>{words.title ?? "Leave without saving?"}</DialogTitle>
            <DialogDescription>{line}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button ref={keep} variant="ghost" onClick={blocker.stay}>Keep editing</Button>
            <Button variant="destructive" onClick={() => { words.onLeave?.(); blocker.proceed(); }}>{words.leave ?? "Leave"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    ),
  };
}
