import { type ComponentProps, type ComponentType, useEffect, useState } from "react";
import { noteStaleCode, whyLoadFailed } from "@/shared/lib/appUpdate";
import { reloadForUpdate } from "@/shared/lib/useAppUpdate";
import { Button } from "@/shared/ui/button";
import { Loading } from "@/shared/ui/Loading";
import { Skeleton } from "@/shared/ui/skeleton";
import type { Comments as Eager } from "./Comments";

type Props = ComponentProps<typeof Eager>;

// The size budget (E43-S15): a post's comments (their list, composer and actions) load when they're first opened, not
// with every feed
let loaded: ComponentType<Props> | undefined;
let importComments: () => Promise<{ Comments: ComponentType<Props> }> = () => import("./Comments");
const load = () => importComments().then((m) => { loaded = m.Comments; return m.Comments; });

/** For tests: how the comments' code is fetched, and forgetting what was loaded. */
export function setCommentsImportForTests(next: typeof importComments) {
  importComments = next;
  loaded = undefined;
}

/**
 * Comments whose code didn't come say so in their place, never by breaking the feed (#1431's lazy panel): after a
 * deploy the code is gone until a reload, so it offers Reload; otherwise Try again, or that they're offline. While it
 * loads, a skeleton, said politely only if it's slow (Loading).
 */
export function Comments(props: Props) {
  const [Loaded, setLoaded] = useState<ComponentType<Props> | undefined>(() => loaded);
  const [failed, setFailed] = useState<"stale" | "offline" | "other" | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (Loaded) return;
    let live = true;
    load().then((comments) => { if (live) setLoaded(() => comments); }, (error: unknown) => {
      // P1699-3: the update only when the server's version really changed (whyLoadFailed)
      void whyLoadFailed(error).then((why) => {
        if (!live) return;
        if (why === "stale") noteStaleCode();
        setFailed(why);
      });
    });
    return () => { live = false; };
  }, [Loaded, attempt]);
  if (Loaded) return <Loaded {...props} />;
  if (failed) {
    const stale = failed === "stale";
    return (
      // HP-1: offline is said once, by the app's banner, so this line isn't an alert then; the others are news
      <div role={failed === "offline" ? undefined : "alert"} className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed p-3 text-sm">
        <span>{stale ? "Clubroom was updated. Reload to see the comments."
          : failed === "offline" ? "You're offline. Try again when you're back." : "Couldn't open the comments. Check your connection and try again."}</span>
        <Button variant="outline" size="sm" onClick={stale ? reloadForUpdate : () => { setFailed(null); setAttempt((n) => n + 1); }}>
          {stale ? "Reload" : "Try again"}
        </Button>
      </div>
    );
  }
  return <Loading label="Loading the comments…" className="mt-3"><Skeleton className="h-16" /></Loading>;
}
