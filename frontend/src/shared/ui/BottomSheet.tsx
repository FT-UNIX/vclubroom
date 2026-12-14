import type { ReactNode } from "react";
import { Dialog, DialogContent, DialogTitle } from "./dialog";
import { SheetHandle } from "./SheetHandle";

/**
 * A phone sheet from the bottom edge (E58-S05): a grab handle, 48 px rows inside, and the dim backdrop every sheet
 * shares: rgb(5 6 14 / .55), not blurred, so what's behind stays readable. It sits on the keyboard and no taller than
 * what's visible (PW-A 6), and from sm it's centred, 560 px at most, never stretched across a tablet (TZ-3; #1074, #1089).
 */
export function BottomSheet({ open, onOpenChange, title, titleVisible = false, children, ...rest }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Names the sheet; shown only with `titleVisible`. */
  title: string;
  titleVisible?: boolean;
  children: ReactNode;
} & Record<`data-${string}`, string>) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} {...rest}
                     overlayClassName="bg-[rgb(5_6_14/0.55)] supports-backdrop-filter:backdrop-blur-none"
                     className="top-auto bottom-[var(--keyboard-inset,0px)] left-0 right-0 max-h-[calc(min(85dvh,var(--vv-height,100dvh)-1rem)-var(--sa-top))] max-w-none translate-x-0 translate-y-0 gap-0 overflow-y-auto rounded-t-2xl rounded-b-none p-0 pt-2 pb-[max(1rem,var(--sa-bottom))] [[data-keyboard=open]_&]:pb-4 pl-[var(--sa-left)] pr-[var(--sa-right)] sm:mx-auto sm:max-w-[35rem] data-open:slide-in-from-bottom data-open:zoom-in-100 data-closed:slide-out-to-bottom data-closed:zoom-out-100">
        <SheetHandle onClose={() => onOpenChange(false)} className="mb-2" />
        <DialogTitle className={titleVisible ? "px-5 pb-2 text-sm font-semibold text-muted-foreground" : "sr-only"}>{title}</DialogTitle>
        {children}
      </DialogContent>
    </Dialog>
  );
}
