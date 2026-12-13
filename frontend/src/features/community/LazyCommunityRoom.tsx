import { type ComponentProps, type ComponentType, useEffect, useState } from "react";
import { lazyPart } from "@/shared/lib/lazyPart";
import { ErrorState } from "@/shared/ui/ErrorState";
import { Skeleton } from "@/shared/ui/skeleton";
import type { CommunityRoom as Eager } from "./CommunityRoom";

type Props = ComponentProps<typeof Eager>;

// Chat's code loads when someone picks Chat: Posts is the default view, and Community stays within its size budget
const part = lazyPart<ComponentType<Props>>(() => import("./CommunityRoom").then((m) => m.CommunityRoom));

/** F465-2: while it loads, a skeleton screen readers hear as loading; if it doesn't come, a line with Try again. */
export function CommunityRoom(props: Props) {
  const [Room, setRoom] = useState<ComponentType<Props> | undefined>(() => part.loaded());
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (Room) return;
    let live = true;
    part.load().then((loaded) => { if (live) setRoom(() => loaded); }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [Room, attempt]);
  if (Room) return <Room {...props} />;
  if (failed) return <ErrorState what="the chat" onRetry={() => { setFailed(false); setAttempt((n) => n + 1); }} />;
  return (
    <div aria-busy="true">
      <Skeleton className="h-64" />
      <span className="sr-only">Loading the chat</span>
    </div>
  );
}
