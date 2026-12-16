import { CopyIcon, KeyRoundIcon } from "lucide-react";
import { useState } from "react";
import { formatDate, formatDateTime } from "@/shared/lib/dates";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { Input } from "@/shared/ui/input";
import { type CreatedToken, type Token, useRevokeToken, useTokens } from "./api";
import { CreateTokenDialog, type TokenForm } from "./CreateTokenDialog";
import { MAX_ACTIVE_TOKENS, describeScopes } from "./scopes";
import { useConfirmResume } from "@/features/auth";
import { Link } from "@/shared/navigation";
import { failedLoad } from "@/shared/ui/failedLoad";
import { Skeleton } from "@/shared/ui/skeleton";
import { copyText } from "@/shared/lib/copyText";
import { isolate } from "@/shared/lib/bidi";

/**
 * Settings › Developer tokens (E20-S02): personal access tokens for your own scripts and apps. A new token's value is
 * shown once, right after it is made; the list shows what each may do, when it expires and when it was last used.
 */
export function TokensPanel() {
  const tokensQuery = useTokens();
  const { data: tokens } = tokensQuery;
  // LS-1 (#1573): loading and a failed load never read as "No tokens yet.", nor offer New token
  const loaded = !tokensQuery.isPending && !tokensQuery.isError;
  const revoke = useRevokeToken();
  // SD-2b: back from confirming with 42, the form that asked reopens with what was typed
  const resumed = useConfirmResume<TokenForm>("create-token");
  const [creating, setCreating] = useState(!!resumed);
  const [created, setCreated] = useState<CreatedToken | null>(null);
  const [revoking, setRevoking] = useState<Token | null>(null);
  const active = (tokens ?? []).filter((t) => !t.expired).length;
  const full = active >= MAX_ACTIVE_TOKENS;

  return (
    <div className="space-y-3 text-sm">
      <p className="text-muted-foreground">
        Let your own scripts and apps use the Clubroom API as you, within the scopes you choose. Send the token in
        an <code>Authorization: Bearer</code> header; the <Link className="text-link underline underline-offset-4" to="/developers/api">API docs</Link> name
        the scope each endpoint needs.
      </p>
      {created && (
        <div className="space-y-2 rounded-lg border p-3">
          <p className="font-medium">“{isolate(created.details?.name)}” is ready. Copy it now: it won't be shown again.</p>
          <div className="flex gap-2">
            <Input id="new-token" aria-label="New token" readOnly value={created.token ?? ""} className="font-mono text-base sm:pointer-fine:text-xs"
                   onFocus={(e) => e.target.select()} />
            <Button variant="outline"
                    onClick={() => void copyText(created.token ?? "", "Token", { select: "new-token" })}>
              <CopyIcon aria-hidden="true" /> Copy
            </Button>
          </div>
          <p className="text-muted-foreground">Anyone with it can act as you within its scopes: keep it out of code you share.</p>
        </div>
      )}
      {tokensQuery.isPending ? <div className="space-y-2" aria-hidden="true"><Skeleton className="h-16" /><Skeleton className="h-16" /></div> : failedLoad(tokensQuery, "your tokens", { compact: true })}
      {loaded && tokens?.length === 0 && <p>No tokens yet.</p>}
      <ul aria-label="Your tokens" className="space-y-2">
        {tokens?.map((token) => (
          <li key={token.id} className="flex flex-wrap items-start justify-between gap-2 rounded-lg border p-3">
            <div className="min-w-0 space-y-1">
              <p className="flex flex-wrap items-center gap-2 font-medium">
                {token.name}
                <span className="font-mono text-xs font-normal text-muted-foreground">vcr_pat_…{token.lastFour}</span>
                {token.expired ? <Badge variant="destructive">Expired</Badge>
                  : !token.expiresAt && <Badge variant="outline">Never expires</Badge>}
              </p>
              <p className="text-xs text-muted-foreground">{describeScopes(token.scopes ?? [])}</p>
              <p className="text-xs text-muted-foreground">
                Created {token.createdAt && formatDate(token.createdAt)}
                {token.expiresAt && ` · ${token.expired ? "Expired" : "Expires"} ${formatDate(token.expiresAt)}`}
                {token.lastUsedAt ? ` · Last used ${formatDateTime(token.lastUsedAt)}` : " · Never used"}
              </p>
            </div>
            <Button variant="outline" size="sm" onClick={() => setRevoking(token)}>Revoke…</Button>
          </li>
        ))}
      </ul>
      {/* SR-6 (#1800, PT-30): at the limit New token stays in the tab order, tied to why, and a press does nothing */}
      {loaded && (
        <Button aria-disabled={full || undefined} aria-describedby={full ? "token-limit" : undefined}
                onClick={() => { if (!full) setCreating(true); }}><KeyRoundIcon aria-hidden="true" /> New token</Button>
      )}
      {/* failure-copy.md TOKEN_LIMIT_REACHED: {n} is the count the server listed, never a number written into the app */}
      {full && <p id="token-limit" className="text-muted-foreground">You have {active} tokens. Delete one to make another.</p>}
      {creating && (
        <CreateTokenDialog onClose={() => setCreating(false)} resumed={resumed}
                           onCreated={(token) => {
                             setCreated(token);
                             setCreating(false);
                             // DT-2 (#1140): to the new token, once the dialog has given focus back
                             requestAnimationFrame(() => requestAnimationFrame(() => document.getElementById("new-token")?.focus()));
                           }} />
      )}
      <ConfirmDialog action="revoke the token" open={revoking !== null} title={`Revoke “${isolate(revoking?.name ?? "")}”?`} confirmLabel="Revoke"
                     description="The scripts and apps using it stop working at once. This can't be undone."
                     onConfirm={async () => {
                       await revoke.mutateAsync(revoking?.id ?? "");
                       if (created?.details?.id === revoking?.id) setCreated(null);
                     }}
                     onClose={() => setRevoking(null)} />
    </div>
  );
}
