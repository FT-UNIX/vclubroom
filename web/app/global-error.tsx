"use client";
import "@/app/theme.css";
import { isStaleCode } from "@/shared/lib/appUpdate";

/**
 * The root layout itself failed, so there is no shell, no providers and no router: plain markup with the error page's
 * words (NX-3). The server logged the error under its ID.
 */
export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  if (isStaleCode(error)) {                       // UP-1 (#1359): its code file is gone after a deploy
    return (
      <html lang="en">
        <body className="flex min-h-svh items-center justify-center bg-background p-6 text-foreground">
          <main className="flex max-w-md flex-col items-center gap-3 text-center">
            <img src="/logo.svg" alt="" className="size-12 [image-rendering:pixelated]" />
            <h1 className="font-display text-[28px] leading-none">Clubroom was updated.</h1>
            <p className="text-sm text-muted-foreground">Reload to get the new version.</p>
            <a href="" className="rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground">Reload</a>
          </main>
        </body>
      </html>
    );
  }
  return (
    <html lang="en">
      <body className="flex min-h-svh items-center justify-center bg-background p-6 text-foreground">
        <main className="flex max-w-md flex-col items-center gap-3 text-center">
          <img src="/logo.svg" alt="" className="size-12 [image-rendering:pixelated]" />
          <h1 className="font-display text-[28px] leading-none">Something went wrong on our side.</h1>
          <p className="text-sm text-muted-foreground">Try again in a moment. If it keeps happening, the status page says whether we know.</p>
          <p className="flex gap-2">
            <a href="" className="rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground">Try again</a>
            <a href="/status" className="rounded-md border px-3 py-2 text-sm">Status</a>
          </p>
          {error.digest && <p className="text-xs text-muted-foreground">Error ID <span className="font-mono select-all">{error.digest}</span></p>}
        </main>
      </body>
    </html>
  );
}
