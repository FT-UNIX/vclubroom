"use client";
import { useEffect } from "react";
import { ErrorView } from "@/app/ErrorView";
import { isStaleCodeError, noteStaleCode } from "@/shared/lib/appUpdate";

/** A page failed while rendering, on the server or here: our error page inside the shell, never Next's (NX-3). */
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
    if (isStaleCodeError(error)) noteStaleCode();          // UP-1: Next's chunk error after a deploy, the update bar too
  }, [error]);
  return <div className="mx-auto max-w-2xl py-4"><ErrorView error={error} errorId={error.digest} onRetry={reset} /></div>;
}
