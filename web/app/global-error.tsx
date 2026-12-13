"use client";
import "@/app/theme.css";
import { isStaleCodeError } from "@/shared/lib/appUpdate";
import { reloadForUpdate } from "@/shared/lib/useAppUpdate";

/**
 * The root layout itself failed, so there is no shell, no providers and no router: plain markup with the error page's
 * words (NX-3). The server logged the error under its ID.
 */
export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  // UP-1 (EF-4): the shell's own code file is gone after a deploy; only a reload helps
  const updated = isStaleCodeError(error);
  return (
    <html lang="en">
      <body className="flex min-h-svh items-center justify-center bg-background p-6 text-foreground">
        <main className="flex max-w-md flex-col items-center gap-3 text-center">
          <img src="/logo.svg" alt="" className="size-12 [image-rendering:pixelated]" />
          <h1 className="font-display text-[28px] leading-none">{updated ? "Clubroom was updated." : "Something went wrong on our side."}</h1>
          <p className="text-sm text-muted-foreground">
            {updated ? "Reload to get the new version." : "Try again in a moment. If it keeps happening, the status page says whether we know."}
          </p>
          <p className="flex gap-2">
            {/* FUB-3: Reload keeps unsent chat messages as drafts first (reloadForUpdate), like the bar's */}
            {updated ? <button type="button" onClick={reloadForUpdate} className="rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground">Reload</button>
              : <a href="" className="rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground">Try again</a>}
            {!updated && <a href="/status" className="rounded-md border px-3 py-2 text-sm">Status</a>}
          </p>
          {error.digest && <p className="text-xs text-muted-foreground">Error ID <span className="font-mono select-all">{error.digest}</span></p>}
        </main>
      </body>
    </html>
  );
}
