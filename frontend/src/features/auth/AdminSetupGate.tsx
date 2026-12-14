import { useQueryClient } from "@tanstack/react-query";
import { logout } from "./logout";
import { endSessionHere } from "./sessionEnd";
import { TwoFactorPanel } from "./TwoFactorPanel";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";

/**
 * E23-S03: an administrator without a second factor sees only this, on every page that needs sign-in, until it's
 * set up and the recovery codes are saved. The backend holds back their admin rights meanwhile.
 */
export function AdminSetupGate({ onDone }: { onDone: () => void }) {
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
          <CardTitle className="text-xl">Set up two-factor login</CardTitle>
          <CardDescription>
            Administrators log in with a code from an authenticator app as well as their password. Your
            admin rights come back as soon as it's set up.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <TwoFactorPanel onCodesSaved={onDone} />
          <Button variant="link" className="h-auto px-0 text-muted-foreground" onClick={signOut}>Log out</Button>
        </CardContent>
      </Card>
    </div>
  );
}
