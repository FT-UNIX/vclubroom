import { BottomSheet } from "@/shared/ui/BottomSheet";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/shared/ui/dialog";

/**
 * SD-1 (#1188; UXM-26): before logging out. On phones Log out always asks (it's the last row, under the thumb, and a
 * stray tap costs a 42 login and two-factor); from 1024 px it asks only when other devices are logged in, offering to
 * log them out too.
 */
export function LogoutChoice({ open, phone, others, pushHere = false, busy, onClose, onLogOut, onEverywhere }: {
  open: boolean;
  phone: boolean;
  /** The other devices logged in; 0 when none, or when they couldn't be counted. */
  others: number;
  /** LC-3: this phone gets push, which logging out stops. */
  pushHere?: boolean;
  busy: boolean;
  onClose: () => void;
  onLogOut: () => void;
  onEverywhere: () => void;
}) {
  const line = others > 0
    ? `You're also logged in on ${others} other ${others === 1 ? "device" : "devices"}.`
    : "Log out of Clubroom on this phone?";
  const buttons = (
    <>
      <Button variant="destructive" aria-disabled={busy || undefined} onClick={() => { if (!busy) onLogOut(); }}>Log out</Button>
      {others > 0 && <Button variant="outline" aria-disabled={busy || undefined} onClick={() => { if (!busy) onEverywhere(); }}>Log out everywhere</Button>}
      <Button variant="ghost" onClick={onClose}>Cancel</Button>
    </>
  );
  if (phone) {
    return (
      <BottomSheet open={open} onOpenChange={(next) => { if (!next) onClose(); }} title="Log out" data-logout-sheet="">
        {/* KB-2: the line is the sheet's description, so opening it reads more than "Log out, dialog" */}
        <DialogDescription className="px-5 pb-3 text-sm text-foreground">{line}{pushHere && " Notifications to this phone stop."}</DialogDescription>
        <div className="flex flex-col gap-2 px-5 pb-5 [&>button]:min-h-12">{buttons}</div>
      </BottomSheet>
    );
  }
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Log out?</DialogTitle>
          <DialogDescription>{line}</DialogDescription>
        </DialogHeader>
        <DialogFooter>{buttons}</DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
