"use client";
import "@/app/theme.css";
import { useEffect, useState } from "react";
import { type LoadFailureKind, whyLoadFailed } from "@/shared/lib/appUpdate";
import { reloadSoon } from "@/shared/lib/reloadSoon";
// the tiny module, not deferredBoundary or OfflinePage: no toasts or components in the root bundle
import { BACK_ONLINE_RETRY_MS, isLoadFailure } from "@/shared/lib/loadFailure";
import { prefersDark } from "../client/prefersDark";

type Kind = LoadFailureKind | "crash";

/** W-2 (#1699, PT-9): the root layout's failure, told apart as the shell's error page tells it apart. */
function useKind(error: Error): Kind {
  const offlineNow = typeof navigator !== "undefined" && navigator.onLine === false;
  const load = isLoadFailure(error);
  const [why, setWhy] = useState<LoadFailureKind | null>(null);
  useEffect(() => {
    if (offlineNow || !load) return;
    let live = true;
    void whyLoadFailed(error).then((kind) => { if (live) setWhy(kind); });
    return () => { live = false; };
  }, [error, offlineNow, load]);
  if (offlineNow) return "offline";
  if (!load) return "crash";
  return why ?? "other";                                           // while the version is asked: never a blank page
}


const WORDS: Record<Kind, { title: string; line: string; tab: string }> = {
  offline: { title: "You're offline.", line: "This page needs a connection. It loads by itself when you're back.", tab: "You're offline" },
  stale: { title: "Clubroom was updated.", line: "Reload to get the new version.", tab: "Clubroom was updated" },
  other: { title: "Couldn't load this page", line: "Check your connection, then try again. If it keeps happening, it's on our side.", tab: "Couldn't load this page" },
  crash: { title: "Something went wrong on our side.", line: "Try again in a moment. If it keeps happening, the status page says whether we know.", tab: "Something went wrong" },
};

/**
 * The root layout itself failed, so there is no shell, no providers and no router: plain markup with the error page's
 * words (NX-3), in PT-9's order (W-2, #1699): offline (it tries again by itself a second after the connection is
 * back); a deploy, only when the server's version differs; a load that failed otherwise; and a real crash, with the
 * ID the server logged it under.
 */
export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  const kind = useKind(error);
  useEffect(() => {
    if (kind !== "offline") return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const back = () => { timer = setTimeout(() => window.location.reload(), BACK_ONLINE_RETRY_MS); };
    window.addEventListener("online", back, { once: true });
    return () => { window.removeEventListener("online", back); clearTimeout(timer); };
  }, [kind]);
  const words = WORDS[kind];
  const [dark] = useState(prefersDark);
  return (
    <html lang="en" className={dark ? "dark" : undefined} suppressHydrationWarning>
      <head><title>{`${words.tab} · Clubroom`}</title></head>
      <body className="flex min-h-svh items-center justify-center bg-background p-6 text-foreground">
        <main role={kind === "offline" ? "status" : undefined} className="flex max-w-md flex-col items-center gap-3 text-center">
          <img src={kind === "offline" ? "/duck/nap.svg" : "/logo.svg"} alt="" className="size-12 [image-rendering:pixelated]" />
          <h1 className="font-display text-[1.75rem] leading-none">{words.title}</h1>
          <p className="text-sm text-muted-foreground">{words.line}</p>
          <p className="flex gap-2">
            {/* FUB-3: Reload keeps unsent chat messages as drafts first (reloadSoon), like the bar's */}
            {kind === "stale"
              ? <button type="button" onClick={reloadSoon} className="rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground">Reload</button>
              : <a href="" className="rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground">Try again</a>}
            {kind === "crash" && <a href="/status" className="rounded-md border px-3 py-2 text-sm">Status</a>}
          </p>
          {kind === "crash" && error.digest && <p className="text-xs text-muted-foreground">Error ID <span className="font-mono select-all">{error.digest}</span></p>}
        </main>
      </body>
    </html>
  );
}
