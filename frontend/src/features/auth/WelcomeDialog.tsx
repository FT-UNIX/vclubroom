import { useState } from "react";
import { isolate } from "@/shared/lib/bidi";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@/shared/navigation";
import { api } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/shared/ui/dialog";
import type { Me } from "./useMe";

type Membership = components["schemas"]["MyClubMembership"];

/**
 * E37-S02: once, after the first Login with 42 lands in an account an admin prepared: what's already there (clubs and
 * roles) and one Continue. A password is offered, never required.
 */
export function WelcomeDialog({ me }: { me: Me }) {
  const queryClient = useQueryClient();
  // load-state: suggestions only; without them the welcome still works
  const { data: clubs = [] } = useQuery({
    queryKey: ["me", "memberships"],
    queryFn: async () => ((await api.GET("/api/me/memberships")).data ?? []) as Membership[],
  });
  const seen = useMutation({
    mutationFn: async () => { await api.POST("/api/me/welcome-seen"); },
    // #432 review: only the server's yes touches ["me"]; writing it on a failure would stamp a guessed person as
    // confirmed (useMe's 401 rule reads dataUpdatedAt)
    onSuccess: () => queryClient.setQueryData(["me"], { ...me, welcomePending: false }),
  });
  const [closed, setClosed] = useState(false);
  // errors: seen.mutate() may fail quietly: the welcome closes anyway (closed) and shows again next time
  const dismiss = () => { setClosed(true); seen.mutate(); };
  const firstName = (me.displayName ?? me.login ?? "").split(" ")[0];
  return (
    <Dialog open={!closed} onOpenChange={(open) => { if (!open) dismiss(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Welcome, {isolate(firstName)}</DialogTitle>
          <DialogDescription>
            Your account was set up by an admin; it's now linked to 42{me.fortyTwoLogin ? ` (login: ${me.fortyTwoLogin})` : ""}.
          </DialogDescription>
        </DialogHeader>
        {clubs.length > 0 && (
          <div className="space-y-2">
            <p className="text-sm font-medium">Already waiting for you</p>
            <ul className="space-y-1 text-sm">
              {clubs.map((club) => (
                <li key={club.clubId ?? club.slug}>
                  {club.name}
                  <span className="text-muted-foreground">
                    {club.owner ? " · owner" : ""}{(club.roles ?? []).filter((r) => r.name).map((r) => ` · ${r.name}`).join("")}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <p className="text-sm text-muted-foreground">
          You can also <Link to="/settings/security" className="text-link underline underline-offset-4" onClick={dismiss}>set a password</Link> to log in without 42. It's optional.
        </p>
        <DialogFooter>
          <Button onClick={dismiss}>Continue</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
