import { useMutation, useQuery } from "@tanstack/react-query";
import { HIT_AREA_44 } from "@/shared/ui/hitArea";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { usePageTitle } from "@/shared/lib/usePageTitle";
import { Link, useSearchParams } from "@/shared/navigation";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";
import { Skeleton } from "@/shared/ui/skeleton";
import { useMe } from "./useMe";
import { markLoginViaLink } from "./viaLink";

// SD-9 (#1771): the dead link's state
const DEAD_TITLE = "This login link doesn't work any more";
const DEAD = "It was already used, or it's too old. Ask for a new one, and say an admin sent you a link.";

/**
 * /sign-in-link?token= (R7E-3, #1221): an admin's emailed sign-in link asks first, "Log in as @rui?". Opening the page
 * uses nothing up, so mail scanners that open links can't spend it; only Log in does. Then on to wherever the server
 * says (the second factor, or Security with restored=1), as a full load: the session is new.
 */
export function SignInLinkPage() {
  usePageTitle("Log in with a link");
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const preview = useQuery({
    queryKey: ["sign-in-link", token],
    queryFn: async () => (await api.GET("/api/public/sign-in-link/preview", { params: { query: { token } } })).data,
    enabled: !!token,
    retry: false,
  });
  const { data: me } = useMe();
  const use = useMutation({
    mutationFn: async () => (await api.POST("/api/public/sign-in-link", { body: { token } })).data,
    onSuccess: (answer) => { markLoginViaLink(); window.location.assign(answer?.next || "/"); },
  });
  const busy = use.isPending || use.isSuccess;                     // logging in, or leaving for the next page
  // F351-2: unknown (404), used or expired (410) or malformed (400) all read the same: this link is spent
  const spent = (error: unknown) => error instanceof ApiError && [400, 404, 410].includes(error.status);
  const failed = !token || spent(preview.error) || spent(use.error);

  return (
    <div className="mx-auto max-w-md py-10">
      <Card>
        <CardHeader>
          <CardTitle className="text-xl">{failed ? DEAD_TITLE : preview.data?.login ? `Log in as @${preview.data.login}?` : "Log in with a link"}</CardTitle>
          {!failed && <CardDescription>This link logs you in to Clubroom once. If you didn't ask for it, close this page.</CardDescription>}
          {/* F351-4: someone else is logged in in this browser; continuing ends that */}
          {!failed && me?.login && preview.data?.login && me.login !== preview.data.login && (
            <p className="text-sm font-medium">You're logged in as @{me.login}. Continuing logs you out of that account.{/* rtl-ok: a login, ASCII only */}</p>
          )}
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          {failed ? (
            <>
              <p role="alert">{DEAD}</p>
              <p className="flex flex-wrap gap-x-4 gap-y-1">
                <Link to="/cant-log-in?what=OTHER" className="font-semibold text-link underline underline-offset-4">Can't log in?</Link>
                <Link to="/login" className="text-link underline underline-offset-4">Go to the login page</Link>
              </p>
            </>
          ) : preview.isPending ? <Skeleton className="h-10" /> : preview.isError ? (
            <p role="alert">Couldn't check this link. <Button variant="link" className={`h-auto p-0 ${HIT_AREA_44}`} onClick={() => void preview.refetch()}>Try again</Button></p>
          ) : (
            <>
              {/* errors: shown under the button */}
              {/* LF-3 (PT-30, FC2-5): aria-disabled while it logs in, so focus stays on it; a second press does nothing */}
              <Button className="w-full" aria-disabled={busy || undefined} onClick={() => { if (!busy) use.mutate(); }}>{busy ? "Logging in…" : "Log in"}</Button>
              {use.isError && <p role="alert" className="text-destructive">Couldn't log in. Try again.</p>}
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
