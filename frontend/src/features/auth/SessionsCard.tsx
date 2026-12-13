import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MonitorSmartphoneIcon } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";
import { confirmed } from "@/shared/lib/confirmIdentity";
import { formatRelative } from "@/shared/lib/dates";
import { Button } from "@/shared/ui/button";
import { ErrorState } from "@/shared/ui/ErrorState";
import { Skeleton } from "@/shared/ui/skeleton";
import { toastError } from "@/shared/ui/toastError";
import { ConfirmResumeNote } from "./confirmResume";

type Session = components["schemas"]["SessionView"];
const key = ["me", "sessions"] as const;

/**
 * "Your sessions" (SD-1, #1188), in Settings › Security for every account, 42-only ones too: each browser logged in,
 * with "This device" marked, Log out per row, and Log out other devices (which asks to confirm it's you, SD-2).
 * For the shared cluster iMac you forgot to log out of.
 */
export function SessionsCard() {
  const queryClient = useQueryClient();
  const { data: sessions, isPending, isError, refetch, isRefetching } = useQuery({
    queryKey: key,
    queryFn: async () => (await api.GET("/api/me/sessions")).data ?? [],
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: key });
  const logOutOne = useMutation({
    mutationFn: async (id: string) => { await api.DELETE("/api/me/sessions/{sessionId}", { params: { path: { sessionId: id } } }); },
    onSuccess: () => toast.success("That device is logged out."),
    onError: (error) => toastError(error, "log out that device"),                             // F369-5
    onSettled: refresh,
  });
  const logOutOthers = useMutation({
    mutationFn: () => confirmed(async () => (await api.POST("/api/me/sessions/log-out-others")).data,
      { form: "log-out-others", action: "Log out the other devices" }),
    onSuccess: (done) => toast.success(done?.loggedOut === 1 ? "1 other device is logged out." : `${done?.loggedOut ?? 0} other devices are logged out.`),
    onError: (error) => toastError(error, "log out the other devices"),        // a cancelled confirm says nothing (FC2-7)
    onSettled: refresh,
  });

  if (isPending) return <Skeleton className="h-24" />;
  // WQ-2: a failed load isn't an empty list, and must not hide "Log out other devices"
  if (isError && !sessions) return <ErrorState compact what="your sessions" onRetry={() => void refetch()} retrying={isRefetching} />;
  const others = (sessions ?? []).filter((session) => !session.current);
  return (
    <div className="space-y-3">
      <ConfirmResumeNote form="log-out-others" />
      <ul aria-label="Your sessions" className="divide-y rounded-xl border">
        {(sessions ?? []).map((session) => (
          <SessionRow key={session.id} session={session} busy={logOutOne.isPending && logOutOne.variables === session.id}
                      onLogOut={() => logOutOne.mutate(session.id)} />
        ))}
      </ul>
      {others.length > 0 && (
        <Button variant="outline" aria-disabled={logOutOthers.isPending || undefined}
                onClick={() => { if (!logOutOthers.isPending) logOutOthers.mutate(); }}>
          {logOutOthers.isPending ? "Logging out…" : "Log out other devices"}
        </Button>
      )}
    </div>
  );
}

function SessionRow({ session, busy, onLogOut }: { session: Session; busy: boolean; onLogOut: () => void }) {
  const where = [session.device, session.place, session.current ? "active now" : `active ${formatRelative(session.lastActiveAt)}`]
    .filter(Boolean).join(" · ");
  return (
    <li className="flex min-h-14 items-center gap-3 px-3 py-2">
      <MonitorSmartphoneIcon aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
      <p className="min-w-0 flex-1 text-sm">
        {where}
        {session.current && <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-xs font-semibold">This device</span>}
      </p>
      {!session.current && (
        <Button variant="ghost" size="sm" aria-disabled={busy || undefined} aria-label={`Log out ${session.device}`}
                onClick={() => { if (!busy) onLogOut(); }}>Log out</Button>
      )}
    </li>
  );
}
