import { type ComponentProps, type ComponentType, useEffect, useState } from "react";
import { reloadForUpdate } from "@/shared/lib/useAppUpdate";
import { lazyPart, StaleCode } from "@/shared/lib/lazyPart";
import { Button } from "@/shared/ui/button";
import { ErrorState } from "@/shared/ui/ErrorState";
import { Skeleton } from "@/shared/ui/skeleton";
import type { CommunityRoom as Eager } from "./CommunityRoom";

type Props = ComponentProps<typeof Eager>;

// Chat's code loads when someone picks Chat: Posts is the default view, and Community stays within its size budget
const part = lazyPart<ComponentType<Props>>(() => import("./CommunityRoom").then((m) => m.CommunityRoom));

/**
 * F465-2: while it loads, a skeleton screen readers hear as loading; if it doesn't come, a line with Try again, or
 * after a deploy, Reload (F481-2).
 */
export function CommunityRoom(props: Props) {
  const [Room, setRoom] = useState<ComponentType<Props> | undefined>(() => part.loaded());
  const [failed, setFailed] = useState<"stale" | "other" | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (Room) return;
    let live = true;
    part.load().then((loaded) => { if (live) setRoom(() => loaded); }, (error: unknown) => { if (live) setFailed(error instanceof StaleCode ? "stale" : "other"); });
    return () => { live = false; };
  }, [Room, attempt]);
  if (Room) return <Room {...props} />;
  // F481-2: after a deploy, the room's code is gone until a reload; the update bar says the same above
  if (failed === "stale") {
    return (
      <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed p-3 text-sm">
        <span>Clubroom was updated. Reload to see the chat.</span>
        <Button variant="outline" size="sm" onClick={reloadForUpdate}>Reload</Button>
      </div>
    );
  }
  if (failed) return <ErrorState compact what="the chat" onRetry={() => { setFailed(null); setAttempt((n) => n + 1); }} />;
  return (
    <div aria-busy="true">
      <Skeleton className="h-64" />
      <span className="sr-only">Loading the chat</span>
    </div>
  );
}
