import { ArrowLeftIcon, ArrowRightIcon, CircleAlertIcon, SearchIcon, TriangleAlertIcon } from "lucide-react";
import { isolate } from "@/shared/lib/bidi";
import { BackLink } from "@/shared/ui/BackLink";
import { useDeferredValue, useState } from "react";
import { Link, useNavigate, useParams } from "@/shared/navigation";
import { toast } from "sonner";
import { ApiError } from "@/shared/api/errors";
import { toastError } from "@/shared/ui/toastError";
import type { components } from "@/shared/api/schema";
import { cn } from "@/shared/lib/utils";
import { Badge } from "@/shared/ui/badge";
import { Button, buttonVariants } from "@/shared/ui/button";
import { Card, CardContent } from "@/shared/ui/card";
import { Input } from "@/shared/ui/input";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Skeleton } from "@/shared/ui/skeleton";
import { type MergeCount, useAdminUsers, useMergeAccounts, useMergePreview } from "./api";
import { Loading } from "@/shared/ui/Loading";
import { CharacterCount, counterShown, overLimitError, textLength } from "@/shared/ui/CharacterCount";
import { failedLoad } from "@/shared/ui/failedLoad";

type Side = components["schemas"]["MergeSide"];

/** How each key of the dry run reads (the backend's AccountMergeStep keys). Keys not here aren't shown. */
const MOVES: Record<string, (n: number) => string> = {
  CLUBS: (n) => `${n} ${n === 1 ? "club" : "clubs"}`,
  OWNED_CLUBS: (n) => `${n} owned ${n === 1 ? "club" : "clubs"}`,
  POSTS: (n) => `${n} ${n === 1 ? "post" : "posts"}`,
  COMMENTS: (n) => `${n} ${n === 1 ? "comment" : "comments"}`,
  CHAT_MESSAGES: (n) => `${n} chat ${n === 1 ? "message" : "messages"}`,
  CONVERSATIONS: (n) => `${n} ${n === 1 ? "conversation" : "conversations"}`,
  COMMUNITY_POSTS: (n) => `${n} Community ${n === 1 ? "post" : "posts"}`,
  COMMUNITY_MESSAGES: (n) => `${n} Community room ${n === 1 ? "message" : "messages"}`,
  FRIENDS: (n) => `${n} ${n === 1 ? "friend" : "friends"}`,
  FOLLOWS: (n) => `${n} ${n === 1 ? "follow" : "follows"}`,
  BADGES: (n) => `${n} ${n === 1 ? "badge" : "badges"}`,
  GOALS: (n) => `${n} ${n === 1 ? "goal" : "goals"} joined`,
  EVENT_RSVPS: (n) => `${n} event ${n === 1 ? "reply" : "replies"}`,
  MEDIA: (n) => `${n} ${n === 1 ? "upload" : "uploads"}`,
  TICKETS: (n) => `${n} Help ${n === 1 ? "request" : "requests"}`,
  REPORTS: (n) => `${n} ${n === 1 ? "report" : "reports"}`,
  APPS: (n) => `${n} registered ${n === 1 ? "app" : "apps"}`,
};

const BLOCKERS: Record<string, string> = {
  SAME_ACCOUNT: "Pick another account to merge in.",
  ALREADY_MERGED: "One of these accounts was already merged.",
  KEEP_NOT_ACTIVE: "The account to keep is disabled: enable it first.",
  MERGE_IN_ADMIN: "Remove admin rights from the account to merge in first.",
  DIFFERENT_42: "Both accounts are linked to different 42 logins, so they're probably different people. Merging isn't possible.",
  // AJ-2 (#1458, #1525)
  MERGE_INTO_ADMIN: "Login methods can't move into an admin account. Close the duplicate account instead.",
  MERGE_OWN_ACCOUNT: "You can't merge an account into your own.",
};

function count(moves: MergeCount[], key: string) {
  return moves.find((m) => m.key === key);
}

function movesList(moves: MergeCount[]) {
  return moves.filter((m) => m.count > 0 && MOVES[m.key]).map((m) => MOVES[m.key](m.count));
}

/**
 * /admin/people/:id/merge (E37-S04): merge someone's duplicate account into this one. Pick the account to merge in,
 * see both side by side and what would move (a dry run: the merge itself, rolled back), then type this account's
 * login and a reason. It can't be undone.
 */
export function MergeAccountsPage() {
  const { id: keepId = "" } = useParams();
  const navigate = useNavigate();
  const [mergeInId, setMergeInId] = useState<string | null>(null);
  const previewQuery = useMergePreview(keepId, mergeInId ?? keepId);
  const { data: preview, isPending, error } = previewQuery;
  const merge = useMergeAccounts();
  const [reason, setReason] = useState("");
  const [long, setLong] = useState(false);                 // FM-1: tried to merge with a reason over the limit
  const [typed, setTyped] = useState("");

  const keep = preview?.keep;
  const mergeIn = mergeInId ? preview?.mergeIn : undefined;
  const moves = mergeInId ? preview?.moves ?? [] : [];
  const [tried, setTried] = useState(false);                     // AJ-2: Merge pressed with something in the way
  const [missing, setMissing] = useState(false);
  const blockers = mergeInId ? preview?.blockers ?? [] : [];

  if (error instanceof ApiError && error.status === 404) {
    // #1111 (NX-3): the shared "isn't available" line
    return <p role="alert">This account isn't available. <Link to="/admin/people" className="text-link underline underline-offset-4">← People</Link></p>;
  }

  async function confirm() {
    if (!keep || !mergeIn) return;
    // AJ-2 (PT-30): Merge stays enabled; with something in the way, pressing it says so, focusing the box
    if (blockers.length > 0) {
      setTried(true);
      requestAnimationFrame(() => document.getElementById("merge-blockers")?.focus());
      return;
    }
    // #1702 (PT-30): a missing reason or confirm is said at its field
    if (!reason.trim() || !matches) {
      setMissing(true);
      document.getElementById(!reason.trim() ? "merge-reason" : "merge-confirm")?.focus();
      return;
    }
    if (textLength(reason.trim()) > 300) { setLong(true); document.getElementById("merge-reason")?.focus(); return; }   // FM-1
    try {
      await merge.mutateAsync({ keepId, mergeInId: mergeIn.id, confirmLogin: typed.trim(), reason: reason.trim() });
      toast.success(`@${mergeIn.handle} was merged into @${keep.handle}.`);   // TO-2 (#1586)
      navigate(`/admin/people?q=${encodeURIComponent(keep.login)}`);
    } catch (e) {
      toastError(e, "merge the accounts");                         // TO-1 (#1586)
    }
  }

  const ready = !!keep && !!mergeIn;
  const matches = !!keep && typed.trim().replace(/^@/, "").toLowerCase() === keep.handle.toLowerCase();

  return (
    <>
      <BackLink to={keep ? `/admin/people?q=${encodeURIComponent(keep.login)}` : "/admin/people"} className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "-ml-2 mb-2")}>
        <ArrowLeftIcon aria-hidden="true" /> People
      </BackLink>
      <PageHeader title="Merge accounts" description="Bring someone's duplicate account into the one they keep. Everything moves over, and the other account is closed." />

      {failedLoad(previewQuery, "the merge preview")}
      {isPending && !keep ? <Loading label="Loading the account…"><Skeleton className="h-40" /></Loading> : keep && (
        <div className="grid items-start gap-3 md:grid-cols-[1fr_auto_1fr]">
          <SideCard title="Keep" side={keep} />
          <ArrowRightIcon aria-hidden="true" className="mx-auto hidden size-5 rotate-180 self-center text-muted-foreground md:block" />
          {mergeIn ? (
            <SideCard title="Merge in" side={mergeIn} moves={moves} onChange={() => { setMergeInId(null); setTyped(""); }} />
          ) : (
            <PickAccount keepId={keepId} onPick={setMergeInId} />
          )}
        </div>
      )}

      {mergeIn && keep && (
        <section aria-labelledby="dry-run" className="mt-6 space-y-4">
          <h2 id="dry-run" className="text-lg font-semibold">What happens</h2>
          <DryRun keep={keep} mergeIn={mergeIn} moves={moves} />

          {ready && (
            <Card>
              <CardContent className="space-y-4">
                <p className="flex gap-2 text-sm font-medium">
                  <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-destructive" />
                  This can't be undone. @{mergeIn.handle} will be closed for good.
                </p>
                <div className="grid gap-1 text-sm">
                  <label htmlFor="merge-reason">Reason (only admins see it)</label>
                  <textarea id="merge-reason" dir="auto" rows={2} placeholder="A Help request number, say T-214" value={reason}
                            onChange={(e) => setReason(e.target.value)}
                            aria-invalid={(long && textLength(reason.trim()) > 300) || (missing && !reason.trim()) || undefined}
                            aria-describedby={[missing && !reason.trim() && "merge-reason-missing", counterShown(textLength(reason.trim()), 300) && "merge-reason-count", long && textLength(reason.trim()) > 300 && "merge-reason-error", "merge-reason-hint"].filter(Boolean).join(" ")}
                            className="rounded-md border bg-background px-2 py-1 placeholder:text-muted-foreground" />
                  <CharacterCount id="merge-reason-count" length={textLength(reason.trim())} limit={300} />
                  {long && textLength(reason.trim()) > 300 && <span id="merge-reason-error" className="text-xs font-medium text-destructive-ink">{overLimitError(textLength(reason.trim()), 300)}</span>}
                  {missing && !reason.trim() && <span id="merge-reason-missing" className="text-xs font-medium text-destructive-ink">Fill this in.</span>}
                  <span id="merge-reason-hint" className="text-xs text-muted-foreground">Goes in the audit log.</span>
                </div>
                <div className="grid gap-1 text-sm">
                  <label htmlFor="merge-confirm">Type <span className="rounded bg-muted px-1 font-mono text-sm">{keep.handle}</span> to confirm</label>
                  <Input id="merge-confirm" autoComplete="off" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} className="max-w-xs"
                         aria-invalid={(missing && !matches) || undefined} aria-describedby={missing && !matches ? "merge-confirm-error" : undefined} />
                  {missing && !matches && <span id="merge-confirm-error" className="text-xs font-medium text-destructive-ink">Type @{keep.handle} to confirm.</span>}
                </div>
                {/* AJ-2: what's in the way, above the button; an alert once Merge was pressed */}
                {blockers.length > 0 && (
                  <div id="merge-blockers" tabIndex={-1} role={tried ? "alert" : undefined}
                       className="flex gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm">
                    <CircleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-destructive" />
                    <div>
                      <p className="font-medium">This merge can't happen:</p>
                      {blockers.map((b) => <p key={b}>{BLOCKERS[b] ?? "This merge isn't possible."}</p>)}
                    </div>
                  </div>
                )}
                <Button variant="destructive" className="bg-destructive text-on-destructive hover:bg-destructive/90 dark:bg-destructive dark:hover:bg-destructive/90"
                        busy={merge.isPending} onClick={() => { if (!merge.isPending) void confirm(); }}>
                  Merge @{mergeIn.handle} into @{keep.handle}
                </Button>
              </CardContent>
            </Card>
          )}
        </section>
      )}
    </>
  );
}

function SideCard({ title, side, moves, onChange }: { title: string; side: Side; moves?: MergeCount[]; onChange?: () => void }) {
  const owns = movesList(side.owns);
  return (
    <Card size="sm">
      <CardContent className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-medium text-muted-foreground">{title}</h2>
          {onChange && <Button variant="ghost" size="sm" onClick={onChange}>Change</Button>}
        </div>
        <div className="flex items-center gap-3">
          {side.avatarUrl
            ? <img src={side.avatarUrl} alt="" className="size-10 rounded-full object-cover" />
            : <span aria-hidden="true" className="grid size-10 place-items-center rounded-full bg-muted font-medium">{(side.displayName ?? side.login).slice(0, 1).toUpperCase()}</span>}
          <div className="min-w-0">
            {/* AP-1: wrapped, never cut: two similar accounts must read differently, on a phone too */}
            <p className="font-medium wrap-anywhere">{side.displayName ?? side.login}</p>
            <p className="font-mono text-xs text-muted-foreground wrap-anywhere">@{side.handle}{side.handle !== side.login ? ` · login ${side.login}` : ""}</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-1">
          {side.role === "ADMIN" && <Badge>Admin</Badge>}
          {side.status === "DISABLED" && <Badge variant="destructive">Disabled</Badge>}
          {side.status === "MERGED" && <Badge variant="secondary">Merged</Badge>}
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          <dt className="text-muted-foreground">Email</dt><dd className="wrap-anywhere">{side.email ?? "None"}</dd>
          <dt className="text-muted-foreground">42</dt><dd>{side.fortyTwoLogin ? `Linked as ${side.fortyTwoLogin}` : "Not linked"}</dd>
          <dt className="text-muted-foreground">Password</dt><dd>{side.password ? "Set" : "None"}</dd>
          <dt className="text-muted-foreground">Two-factor</dt><dd>{side.twoFactor ? "On" : "Off"}</dd>
        </dl>
        <p className="text-sm text-muted-foreground">{owns.length > 0 ? owns.join(" · ") : "Nothing else yet."}</p>
        {moves && count(moves, "TOKENS_REVOKED")?.count ? (
          <p className="text-xs text-muted-foreground">{count(moves, "TOKENS_REVOKED")!.count} access {count(moves, "TOKENS_REVOKED")!.count === 1 ? "token" : "tokens"}</p>
        ) : null}
      </CardContent>
    </Card>
  );
}

function PickAccount({ keepId, onPick }: { keepId: string; onPick: (id: string) => void }) {
  const [query, setQuery] = useState("");
  const deferred = useDeferredValue(query.trim());
  const users = useAdminUsers(deferred);
  const { data } = users;
  const found = deferred.length >= 2 ? (data?.items ?? []).filter((u) => u.id !== keepId && !u.mergedIntoHandle) : [];
  return (
    <Card size="sm">
      <CardContent className="space-y-2">
        <h2 className="text-sm font-medium text-muted-foreground">Merge in</h2>
        <div className="relative">
          <SearchIcon className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input aria-label="Find the account to merge in" placeholder="Login, name or email" className="pl-8" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        {failedLoad(users, "accounts", { compact: true })}
        <ul aria-label="Accounts" className="space-y-1">
          {found.slice(0, 8).map((u) => (
            <li key={u.id}>
              <button type="button" onClick={() => onPick(u.id ?? "")}
                      className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted focus-visible:bg-muted">
                <span className="min-w-0 wrap-anywhere">{u.displayName} <span className="font-mono text-xs text-muted-foreground">@{u.handle ?? u.login}</span></span>
                <span className="shrink-0 text-xs text-muted-foreground">{u.fortyTwoLogin ? `42: ${u.fortyTwoLogin}` : "Local"}</span>
              </button>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

function DryRun({ keep, mergeIn, moves }: { keep: Side; mergeIn: Side; moves: MergeCount[] }) {
  const lines = movesList(moves);
  const both = count(moves, "CLUBS_BOTH");
  const restricted = count(moves, "RESTRICTIONS");
  const ft = count(moves, "SIGN_IN_42");
  const between = count(moves, "CONVERSATIONS_BETWEEN");
  const joined = count(moves, "CONVERSATIONS_JOINED");
  const tokens = count(moves, "TOKENS_REVOKED");
  const notes: string[] = [];
  if (both?.count) notes.push(`Both are in ${both.names.map(isolate).join(", ")}: one membership stays, with the higher role.`);
  if (ft?.count) notes.push(`Logging in with 42 as ${isolate(ft.names[0])} will open ${isolate(`@${keep.handle}`)}.`);
  if (count(moves, "SIGN_IN_PASSWORD")?.count) notes.push(`Logging in with @${mergeIn.handle}'s password will open @${keep.handle}.`);
  if (count(moves, "TWO_FACTOR")?.count) notes.push(`@${mergeIn.handle}'s two-factor moves over: @${keep.handle} has none.`);
  if (between?.count) notes.push("Their messages to each other will be deleted.");
  if (joined?.count) notes.push("Conversations with the same person will become one.");
  if (tokens?.count) notes.push(`${tokens.count} access ${tokens.count === 1 ? "token" : "tokens"} of @${mergeIn.handle} will stop working.`);
  notes.push(`Links to @${mergeIn.handle} will open @${keep.handle}'s profile.`);
  const restrictions: string[] = [];
  if (count(moves, "SUSPENSION")?.count) restrictions.push(`@${mergeIn.handle} is disabled, so @${keep.handle} will be disabled too`);
  if (restricted?.count) restrictions.push(`removed from ${restricted.names.map(isolate).join(", ")}`);
  return (
    <div className="space-y-3 text-sm">
      <p><span className="font-medium">Moves to @{keep.handle}:</span> {lines.length > 0 ? lines.join(", ") : "nothing but the account itself"}.</p>
      {restrictions.length > 0 && (
        <p className="rounded-lg border border-warning/40 bg-warning/5 p-3">
          <span className="font-medium">Restrictions that carry over:</span> {restrictions.join("; ")}.
        </p>
      )}
      <ul className="list-disc space-y-1 pl-5">{notes.map((n) => <li key={n}>{n}</li>)}</ul>
    </div>
  );
}
