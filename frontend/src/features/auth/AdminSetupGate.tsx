import { useQueryClient } from "@tanstack/react-query";
import { logout } from "./logout";
import { endSessionHere } from "./sessionEnd";
import { TwoFactorPanel } from "./TwoFactorPanel";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";
import { usePageTitle } from "@/shared/lib/usePageTitle";

/**
 * E23-S03: an administrator without a second factor sees only this, on every page that needs sign-in, until it's
 * set up and the recovery codes are saved. The backend holds back their admin rights meanwhile.
 */
export function AdminSetupGate({ onDone, firstRun = false, soleAdmin = false }: {
  onDone: () => void;
  /** FR-E1: the first admin's second step, after their account. */
  firstRun?: boolean;
  /** FA-2: nobody else here can reset their two-factor login. */
  soleAdmin?: boolean;
}) {
  usePageTitle("Set up two-factor login");                 // FA-4, #1335
  const queryClient = useQueryClient();
  async function signOut() {
    const me = queryClient.getQueryData<{ provider?: string; fortyTwoLogin?: string | null } | null>(["me"]);
    await logout().catch(() => undefined);
    // as the user menu does (#1188): every tab, then a full load of Log in, so nothing of theirs stays in memory
    endSessionHere(!!me && (me.provider !== "LOCAL" || !!me.fortyTwoLogin));
  }
  return (
    <div className="mx-auto max-w-lg py-10">
      <Card>
        <CardHeader>
          {firstRun && <CardDescription>Step 2 of 2</CardDescription>}
          <CardTitle className="text-xl">Set up two-factor login</CardTitle>
          <CardDescription>
            Administrators log in with a code from an authenticator app as well as their password. Your admin rights
            come back as soon as it's set up.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <TwoFactorPanel onCodesSaved={onDone} />
          {soleAdmin && (
            <p className="text-sm text-muted-foreground">
              You're the only admin. If you lose your phone and these codes, only someone with access to the server can
              reset two-factor login.
            </p>
          )}
          <Button variant="link" className="h-auto px-0 pointer-coarse:px-0 text-muted-foreground" onClick={signOut}>Log out</Button>
        </CardContent>
      </Card>
    </div>
  );
}
