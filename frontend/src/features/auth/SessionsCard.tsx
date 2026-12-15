import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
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
import { Link } from "@/shared/navigation";

type Session = components["schemas"]["SessionView"];
const key = ["me", "sessions"] as const;

/**
 * "Your sessions" (SD-1, #1188), in Settings › Security for every account, 42-only ones too: each browser logged in,
 * with "This device" marked, Log out per row, and Log out other devices (which asks to confirm it's you, SD-2).
 * For the shared cluster iMac you forgot to log out of.
 */
export function SessionsCard() {
  const queryClient = useQueryClient();
  // DE-1: the same reads (and cache keys) as Settings › Developer and Connected apps, which import this feature
  const tokens = useQuery({ queryKey: ["tokens"], queryFn: async () => (await api.GET("/api/me/tokens")).data ?? [] });
  const apps = useQuery({ queryKey: ["authorized-apps"], queryFn: async () => (await api.GET("/api/me/authorized-apps")).data ?? [] });
  const { data: sessions, isPending, isError, refetch, isRefetching } = useQuery({
    queryKey: key,
    queryFn: async () => (await api.GET("/api/me/sessions")).data ?? [],
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: key });
  // DS-1 (#1573): after a row's Log out, focus goes to the next row's, or to Log out other devices after the last one
  const focusNext = useRef<string | null>(null);
  const othersButton = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const logOutOne = useMutation({
    mutationFn: async (id: string) => { await api.DELETE("/api/me/sessions/{sessionId}", { params: { path: { sessionId: id } } }); },
    onSuccess: (_done, id) => {
      const rows = (sessions ?? []).filter((session) => !session.current);
      const at = rows.findIndex((session) => session.id === id);
      focusNext.current = rows[at + 1]?.id ?? "others";
      const device = rows[at]?.device;
      toast.success(device ? `Logged out ${device}.` : "That device is logged out.");       // said politely
    },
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

  useEffect(() => {
    const next = focusNext.current;
    if (!next || !sessions) return;
    if (sessions.some((session) => session.id === focusNext.current) || next === "others") {
      focusNext.current = null;
      const row = next === "others" ? null : document.querySelector<HTMLElement>(`[data-session-logout="${next}"]`);
      (row ?? othersButton.current ?? list.current)?.focus();
    }
  }, [sessions]);

  if (isPending) return <Skeleton className="h-24" />;
  // WQ-2: a failed load isn't an empty list, and must not hide "Log out other devices"
  if (isError && !sessions) return <ErrorState compact what="your sessions" onRetry={() => void refetch()} retrying={isRefetching} />;
  const others = (sessions ?? []).filter((session) => !session.current);
  const hasTokens = (tokens.data?.length ?? 0) > 0;
  const hasApps = (apps.data?.length ?? 0) > 0;
  const keepWorking = hasTokens || hasApps;
  return (
    <div className="space-y-3">
      <ConfirmResumeNote form="log-out-others" />
      <ul ref={list} tabIndex={-1} aria-label="Your sessions" className="divide-y rounded-xl border">
        {(sessions ?? []).map((session) => (
          <SessionRow key={session.id} session={session} busy={logOutOne.isPending && logOutOne.variables === session.id}
                      onLogOut={() => logOutOne.mutate(session.id)} />
        ))}
      </ul>
      {others.length > 0 && (
        <div className="space-y-1">
          <Button ref={othersButton} variant="outline" busy={logOutOthers.isPending} onClick={() => logOutOthers.mutate()}
                  aria-describedby={keepWorking ? "others-keep-working" : undefined}>
            {logOutOthers.isPending ? "Logging out…" : "Log out other devices"}
          </Button>
          {/* DE-1 (#1114): it ends sessions only; tokens and apps someone let in carry on, so say where they're removed */}
          {keepWorking && (
            <p id="others-keep-working" className="text-xs text-muted-foreground">
              {/* only the kinds there are */}
              {hasTokens && hasApps ? <>Your personal tokens and connected apps keep working. Remove them in{" "}
                <Link to="/settings/developer" className="text-link underline underline-offset-4">Settings › Developer</Link> and{" "}
                <Link to="/settings/apps" className="text-link underline underline-offset-4">Settings › Connected apps</Link>.</>
                : hasTokens ? <>Your personal tokens keep working. Remove them in <Link to="/settings/developer" className="text-link underline underline-offset-4">Settings › Developer</Link>.</>
                : <>Your connected apps keep working. Remove them in <Link to="/settings/apps" className="text-link underline underline-offset-4">Settings › Connected apps</Link>.</>}
            </p>
          )}
        </div>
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
        <Button variant="ghost" size="sm" busy={busy} aria-label={`Log out ${session.device}`} data-session-logout={session.id}
                onClick={onLogOut}>Log out</Button>
      )}
    </li>
  );
}
