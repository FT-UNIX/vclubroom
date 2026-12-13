import { Duck } from "./Duck";

/** Shown while a page or the current user is loading: the duck hops (stepped), and stays still under reduced motion (R8I-9). */
export function FullPageSpinner() {
  return (
    <div className="flex min-h-[50vh] flex-col items-center justify-center gap-2" role="status">
      <Duck pose="idle" size={60} className="animate-bounce [animation-timing-function:steps(4,end)] motion-reduce:animate-none" />
      <span className="font-mono text-xs text-muted-foreground">Loading…</span>
    </div>
  );
}
