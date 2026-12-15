import { type ComponentProps, type ComponentType, useEffect, useState } from "react";
import { noteStaleCode, whyLoadFailed } from "@/shared/lib/appUpdate";
import { reloadForUpdate } from "@/shared/lib/useAppUpdate";
import { Button } from "@/shared/ui/button";
import { Loading } from "@/shared/ui/Loading";
import { Skeleton } from "@/shared/ui/skeleton";
import type { CommunityRoom as Eager } from "./CommunityRoom";

type Props = ComponentProps<typeof Eager>;

// Chat's code loads when someone picks Chat: Posts is the default view, and Community stays within its size budget
// (E43-S15)
let loaded: ComponentType<Props> | undefined;
let importRoom: () => Promise<{ CommunityRoom: ComponentType<Props> }> = () => import("./CommunityRoom");
const load = () => importRoom().then((m) => { loaded = m.CommunityRoom; return m.CommunityRoom; });

/** For tests: how the room's code is fetched, and forgetting what was loaded. */
export function setRoomImportForTests(next: typeof importRoom) {
  importRoom = next;
  loaded = undefined;
}

/**
 * #1431: a room whose code didn't come says so in its place, never by breaking the page. After a deploy the code is
 * gone until a reload, so it offers Reload (the update bar says the same above); otherwise Try again, or that they're
 * offline.
 */
export function CommunityRoom(props: Props) {
  const [Room, setRoom] = useState<ComponentType<Props> | undefined>(() => loaded);
  const [failed, setFailed] = useState<"stale" | "offline" | "other" | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (Room) return;
    let live = true;
    load().then((room) => { if (live) setRoom(() => room); }, (error: unknown) => {
      // P1699-3: the update only when the server's version really changed (whyLoadFailed)
      void whyLoadFailed(error).then((why) => {
        if (!live) return;
        if (why === "stale") noteStaleCode();
        setFailed(why);
      });
    });
    return () => { live = false; };
  }, [Room, attempt]);
  if (Room) return <Room {...props} />;
  if (failed) {
    const stale = failed === "stale";
    return (
      // HP-1: offline is said once, by the app's banner, so this line isn't an alert then; the others are news
      <div role={failed === "offline" ? undefined : "alert"} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed p-3 text-sm">
        <span>{stale ? "Clubroom was updated. Reload to see the chat."
          : failed === "offline" ? "You're offline. Try again when you're back." : "Couldn't open the chat. Check your connection and try again."}</span>
        <Button variant="outline" size="sm" onClick={stale ? reloadForUpdate : () => { setFailed(null); setAttempt((n) => n + 1); }}>
          {stale ? "Reload" : "Try again"}
        </Button>
      </div>
    );
  }
  // NS-1 (#1728): while the room's code comes, its frame already has the chat's shape and height (data-chat-frame:
  // theme.css gives the page the chat layout), so the room arriving, or the server's HTML, moves nothing
  return (
    <div data-chat-frame="" className="-ml-[max(1rem,var(--sa-left))] -mr-[max(1rem,var(--sa-right))] flex min-h-0 flex-1 flex-col overflow-hidden bg-card sm:mx-0 sm:rounded-xl sm:border">
      <Loading label="Loading the chat…"><Skeleton className="m-3 min-h-64 flex-1" /></Loading>
    </div>
  );
}
