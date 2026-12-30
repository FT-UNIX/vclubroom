import { KeyRoundIcon, MoreHorizontalIcon, SearchIcon, UserPlusIcon } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/shared/ui/dropdown-menu";
import { differs, useDiscardGuard } from "@/shared/ui/discardGuard";
import { NoResults } from "@/shared/ui/NoResults";
import { useDeferredValue, useRef, useState } from "react";
import { useSearchParams, Link } from "@/shared/navigation";
import { toast } from "sonner";
import { useMe } from "@/features/auth";
import { formatDate } from "@/shared/lib/dates";
import { Badge } from "@/shared/ui/badge";
import { Button, buttonVariants } from "@/shared/ui/button";
import { Card, CardContent } from "@/shared/ui/card";
import { CharacterCount, counterShown, overLimitError, textLength } from "@/shared/ui/CharacterCount";
import { AUDIT_REASON, ConfirmDialog, REASON_MISSING } from "@/shared/ui/ConfirmDialog";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/shared/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/shared/ui/field";
import { useFieldFailures } from "@/shared/ui/fieldFailures";
import { Input } from "@/shared/ui/input";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Skeleton } from "@/shared/ui/skeleton";
import { Switch } from "@/shared/ui/switch";
import { Textarea } from "@/shared/ui/textarea";
import { adminKeys, type AdminUser, useAdminUsers, useCreateUser, useResetPassword, useResetUserTwoFactor, useRevokeUserTokens, useUpdateUser, useExpectFortyTwoLogin, useRestoreAccess, useFortyTwoLoginVisibility, useOverrideLabel } from "./api";
import { temporaryPassword } from "./temporaryPassword";
import { AccountLabel } from "@/shared/ui/AccountLabel";
import { ChoiceSelect } from "@/shared/ui/select";
import { Loading } from "@/shared/ui/Loading";
import { failedLoad } from "@/shared/ui/failedLoad";
import { useQueryClient } from "@tanstack/react-query";
import { ApiError } from "@/shared/api/errors";
import { toastError } from "@/shared/ui/toastError";

import { copyText } from "@/shared/lib/copyText";
import { isolate, plainPersonName } from "@/shared/lib/bidi";

/** "Rui" from Rui Costa: a person's first name, for lines that name them. */
const firstName = (user: AdminUser) => (user.displayName ?? user.login ?? "They").split(" ")[0];

/** PT-31: a reason for the audit log takes up to 500 characters. */
const REASON_LIMIT = 500;

type Confirm = {
  title: string; description: string; label: string; action: string; run: (reason?: string) => Promise<unknown>; withReason?: boolean; tone?: "default" | "danger";
  /** Refusals in this confirm's words (#1525: LAST_ADMIN, ADMIN_ACCOUNT). */
  known?: Record<string, string>;
  /** #1525: why it can't be done, known before the press. */
  blocked?: string;
  busy?: string;
  /** The toast once it's done (#1064: every account action says so). */
  done: string;
} | null;

/**
 * /admin/people, formerly /admin/users (E15-S02, E34-S06): every account, searchable. Admins create local accounts (D-09), make or unmake admins,
 * disable or enable accounts, and reset local passwords. Each change logs that person out everywhere (BR-24).
 * Your own row has no actions: another admin changes your role or status.
 */
/** IP-5 (#1607, AF-10): the admin changes other admins hear of, with the reason given here. */
const TOLD = "Other admins are told, with your reason.";

export function UsersPage() {
  const { data: me } = useMe();
  const [params] = useSearchParams();
  const [query, setQuery] = useState(params.get("q") ?? "");   // /admin/people?q=login, from a notification
  const users = useAdminUsers(useDeferredValue(query.trim()));
  const { data, isPending } = users;
  const update = useUpdateUser();
  const revokeTokens = useRevokeUserTokens();
  const resetTwoFactor = useResetUserTwoFactor();
  const [creating, setCreating] = useState(false);
  const [resetting, setResetting] = useState<AdminUser | null>(null);
  const [preparing, setPreparing] = useState<AdminUser | null>(null);
  const [restoring, setRestoring] = useState<AdminUser | null>(null);
  const [confirm, setConfirm] = useState<Confirm>(null);

  // 1125-1: where focus goes when the confirm closes, when what opened it is gone (a menu item: its row's "…"); a ref,
  // since the confirm itself is already null by the time the dialog gives focus back. Unset: the dialog's own way.
  const focusBack = useRef<(() => HTMLElement | null) | undefined>(undefined);
  function ask(user: AdminUser, change: { platformRole?: "USER" | "ADMIN"; status?: "ACTIVE" | "DISABLED" }, label: string,
               back?: () => HTMLElement | null) {
    const name = isolate(user.displayName ?? user.login ?? "");
    const first = isolate((user.displayName ?? user.login ?? "They").split(" ")[0]);
    const done = change.status === "DISABLED" ? `${isolate(name)}'s account is disabled.` : change.status === "ACTIVE" ? `${isolate(name)} can log in again.`
      : change.platformRole === "ADMIN" ? `${isolate(name)} is an admin.` : `${isolate(name)} is no longer an admin.`;
    // AD-1..3 (#1251, AF-10; U-242 A, U-243 A): what each change does, and that other admins hear of the admin ones
    const [title, description] = change.status === "DISABLED"
      ? [`Disable ${isolate(name)}'s account?`, user.role === "ADMIN"
        ? "They're logged out everywhere, and their admin rights are removed too. If you enable the account again, they come back "
          + "as a member, and their personal tokens and the apps they allowed work again with a member's access. Their clubs and posts stay. "
          + TOLD                                                                // IP-5 (#1607): the other admins' notice
        : "They're logged out everywhere and can't log in until an admin enables the account. Their personal tokens and the apps "
          + "they allowed are paused, and work again if you enable the account. Their clubs and posts stay."]
      : change.status === "ACTIVE"
        // R9A-5: never one silent click; disabling took any admin rights away, so they come back as a member
        ? [`Enable ${isolate(name)}'s account?`, "They can log in again, as a member."
          + (user.disabledAsAdmin ? " Their admin rights don't come back. Make them an admin again if they should be one." : "")]
        : change.platformRole === "ADMIN"
          ? [`Make ${isolate(name)} an admin?`, "Admins can see and change everything in Admin. Everything they do is logged with their name. "
            + `${first} will be logged out everywhere and asked to turn on two-factor login. ${TOLD}`]
          : [`Remove ${isolate(name)}'s admin rights?`, `They're logged out everywhere. They'll still be a member of Clubroom. ${TOLD}`];
    // U-21, #1251: all four ask why; the reason goes in the audit log
    const tone = change.status === "DISABLED" || change.platformRole === "USER" ? "danger" : "default";
    const busy = change.status === "ACTIVE" ? "Enabling…" : undefined;
    // #1348: what failed, in words ("Couldn't disable the account. Try again.")
    const action = change.status === "DISABLED" ? "disable the account" : change.status === "ACTIVE" ? "enable the account"
      : change.platformRole === "ADMIN" ? `make ${isolate(name)} an admin` : `remove ${isolate(name)}'s admin rights`;
    // #1525 (AC-10): the last admin can't stop being one, nor be disabled
    const lastAdmin = `${isolate(firstName(user))} is Clubroom's only admin. Make someone else an admin first.`;
    const removing = change.status === "DISABLED" || change.platformRole === "USER";
    const known = removing ? { LAST_ADMIN: lastAdmin } : undefined;          // a page from before: the server's answer
    const blocked = removing && user.onlyAdmin ? lastAdmin : undefined;      // known from the list: before any press
    focusBack.current = back;
    setConfirm({ title, description, label, action, withReason: true, tone, busy, done, known, blocked, run: (reason) => update.mutateAsync({ userId: user.id ?? "", ...change, reason }) });
  }

  return (
    <>
      <PageHeader title="People" actions={<Button onClick={() => setCreating(true)}><UserPlusIcon aria-hidden="true" /> New local account</Button>} />
      <div className="relative mb-4 max-w-sm">
        <SearchIcon className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input aria-label="Search users" placeholder="Login, name or email" className="pl-8" value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
      {isPending && <Loading label="Loading people…"><Skeleton className="h-24" /></Loading>}
      {failedLoad(users, "the people")}                                {/* AD-1 (#1714) */}
      {data?.items?.length === 0 && <NoResults query={query} onClear={query ? () => setQuery("") : undefined} />}
      {data?.items?.some((user) => user.role === "ADMIN" && user.id !== me?.id) && (
        <p className="mb-2 text-sm text-muted-foreground">Admins' passwords and two-factor are reset by Clubroom's owner, outside the console.</p>
      )}
      <ul aria-label="Users" className="space-y-2">
        {data?.items?.map((user) => {
          const self = user.id === me?.id;
          const disabled = user.status === "DISABLED";
          return (
            <li key={user.id}>
              <Card size="sm" className={disabled ? "opacity-70" : undefined}>
                <CardContent className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 font-medium">
                      {user.displayName}
                      <AccountLabel label={user.label} />
                      <span className="text-sm font-normal text-muted-foreground">{user.login}{user.handle && user.handle !== user.login ? ` · @${user.handle}` : ""}</span>
                      <Badge variant="outline">{user.provider === "LOCAL" ? "Local" : "42"}</Badge>
                      {user.role === "ADMIN" && <Badge>Admin</Badge>}
                      {user.twoFactorEnabled
                        ? <Badge variant="outline" title="Signs in with an authenticator app too">Two-factor login</Badge>
                        : user.role === "ADMIN" && <Badge variant="destructive" title="No admin rights until it's set up">No two-factor login</Badge>}
                      {user.expectedFortyTwoLogin && (
                        <Badge variant="outline" title={`When they first log in with 42 as ${user.expectedFortyTwoLogin}, they land in this account.`}>Waiting for 42: {user.expectedFortyTwoLogin}</Badge>
                      )}
                      {user.mergedIntoHandle
                        ? <Badge variant="secondary">Merged into @{user.mergedIntoHandle}</Badge>
                        : disabled && <Badge variant="destructive">Disabled</Badge>}
                      {self && <Badge variant="secondary">You</Badge>}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {user.email ?? "No email"} · Joined {user.createdAt && formatDate(user.createdAt)}
                      {user.lastLoginAt ? ` · Last login ${formatDate(user.lastLoginAt)}` : " · Never logged in"}
                    </p>
                  </div>
                  {self && <p className="text-xs text-muted-foreground">Another admin changes your own role or status.</p>}
                  {!self && !user.mergedIntoHandle && (
                    <div className="flex flex-wrap gap-1">
                      {disabled
                        ? <Button variant="outline" size="sm" onClick={() => ask(user, { status: "ACTIVE" }, "Enable account")}>Enable</Button>
                        : <Button variant="outline" size="sm" onClick={() => ask(user, { status: "DISABLED" }, "Disable account")}>Disable</Button>}
                      {/* AJ-1 (#1525): an admin's password and two-factor are the owner's to reset, outside the console */}
                      {user.provider === "LOCAL" && user.role !== "ADMIN" && (
                        <Button variant="ghost" size="sm" onClick={() => setResetting(user)}><KeyRoundIcon aria-hidden="true" /> Reset password</Button>
                      )}
                      {user.role !== "ADMIN" && (
                        <Button variant="ghost" size="sm" onClick={() => setRestoring(user)}>Restore access</Button>
                      )}
                      <LabelChoice user={user} />
                      {user.fortyTwoLogin && <FortyTwoLoginChoice user={user} />}
                      {!user.fortyTwoLogin && (
                        <Button variant="ghost" size="sm" onClick={() => setPreparing(user)}>{user.expectedFortyTwoLogin ? "Change 42 login" : "Prepare for 42"}</Button>
                      )}
                      <Link to={`/admin/audit?person=${user.id}`} className={buttonVariants({ variant: "ghost", size: "sm" })}>See audit log</Link>
                      {/* AP2-24 (#1125): admin rights sit behind a menu at the row's end, never beside Disable, where a rushed tap
                          on a phone took the first button; still confirmed. AF-10: a disabled account has none to give or take */}
                      {!disabled && (
                        <DropdownMenu>
                          <DropdownMenuTrigger render={<Button id={`more-for-${user.id}`} variant="ghost" size="icon-sm" aria-label={`More for ${plainPersonName(user)}`}
                                                               className="pointer-coarse:size-11" />}>
                            <MoreHorizontalIcon aria-hidden="true" />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            {/* 1125-1: the item that opens the confirm is gone when it closes, so focus goes back to this row's "…" */}
                            {user.role === "ADMIN"
                              ? <DropdownMenuItem onClick={() => ask(user, { platformRole: "USER" }, "Remove admin", () => document.getElementById(`more-for-${user.id}`))}>Remove admin…</DropdownMenuItem>
                              : <DropdownMenuItem onClick={() => ask(user, { platformRole: "ADMIN" }, "Make admin", () => document.getElementById(`more-for-${user.id}`))}>Make admin…</DropdownMenuItem>}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )}
                      {!disabled && (
                        <Link to={`/admin/people/${user.id}/merge`} className={buttonVariants({ variant: "ghost", size: "sm" })}>Merge an account in</Link>
                      )}
                      <Button variant="ghost" size="sm" onClick={() => setConfirm({
                        title: `Revoke ${isolate(user.displayName ?? user.login)}'s tokens?`,
                        description: "Every personal access token they made stops working at once. Their scripts and apps need new ones.",
                        label: "Revoke tokens",
                        action: "revoke the tokens",
                        withReason: true,
                        done: `${isolate(user.displayName ?? user.login)}'s tokens are revoked.`,
                        run: (reason) => revokeTokens.mutateAsync({ userId: user.id ?? "", reason: reason ?? "" }),
                      })}>Revoke tokens</Button>
                      {user.twoFactorEnabled && user.role !== "ADMIN" && (
                        <Button variant="ghost" size="sm" onClick={() => setConfirm({
                          // AD-2 (UXW-36): reset turns two-factor login off, in the same words everywhere
                          title: `Reset ${isolate(user.displayName ?? user.login)}'s two-factor login?`,
                          description: "Their authenticator app and recovery codes stop working. They log in without a code until they turn two-factor login on again, and they get an email saying so. Only do this after checking it's them."
                            + (user.role === "ADMIN" ? " As an admin, they'll have to turn it on again before using admin pages." : ""),
                          label: "Reset two-factor login",
                          action: "reset their two-factor login",
                          withReason: true,
                          done: `${isolate(user.displayName ?? user.login)}'s two-factor login is off.`,
                          known: { ADMIN_ACCOUNT: `${isolate(firstName(user))} is an admin, so their two-factor can only be reset by Clubroom's owner.` },
                          run: (reason) => resetTwoFactor.mutateAsync({ userId: user.id ?? "", reason: reason ?? "" }),
                        })}>Reset two-factor login</Button>
                      )}
                    </div>
                  )}
                </CardContent>
              </Card>
            </li>
          );
        })}
      </ul>
      {creating && <CreateAccountDialog onClose={() => setCreating(false)} />}
      {resetting && <ResetPasswordDialog user={resetting} onClose={() => setResetting(null)} />}
      {preparing && <PrepareFortyTwoDialog user={preparing} onClose={() => setPreparing(null)} />}
      {restoring && <RestoreAccessDialog user={restoring} onClose={() => setRestoring(null)} />}
      <ConfirmDialog action={confirm?.action ?? "change the account"} open={confirm !== null} title={confirm?.title ?? ""} description={confirm?.description ?? ""}
                     confirmLabel={confirm?.label ?? ""} withReason={confirm?.withReason} tone={confirm?.tone} busyLabel={confirm?.busy} known={confirm?.known} blocked={confirm?.blocked} onConfirm={async (reason) => { const { run, done } = confirm!; await run(reason); toast.success(done); }}
                     finalFocus={() => { const to = focusBack.current?.() ?? null; focusBack.current = undefined; return to; }} onClose={() => setConfirm(null)} />
    </>
  );
}

/** A temporary password field: generated, shown, and copied with a click so the admin can pass it on. */
function PasswordField({ id, value, onChange, error }: { id: string; value: string; onChange: (value: string) => void; error?: string | null }) {
  return (
    <Field>
      <FieldLabel htmlFor={id}>Temporary password</FieldLabel>
      <div className="flex gap-2">
        <Input id={id} value={value} onChange={(e) => onChange(e.target.value)} className="font-mono" aria-invalid={!!error || undefined}
               aria-describedby={error ? `${id}-error ${id}-hint` : `${id}-hint`} />
        <Button type="button" variant="outline" onClick={() => onChange(temporaryPassword())}>Generate</Button>
        <Button type="button" variant="ghost" disabled={!value}
                onClick={() => void copyText(value, "Password", { select: id })}>Copy</Button>
      </div>
      {error && <p id={`${id}-error`} className="text-xs font-medium text-destructive-ink">{error}</p>}
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">Use at least 10 characters. They change it in Settings after logging in.</p>
    </Field>
  );
}

function CreateAccountDialog({ onClose }: { onClose: () => void }) {
  const create = useCreateUser();
  const [tried, setTried] = useState(false);
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState(() => temporaryPassword());
  const [admin, setAdmin] = useState(false);
  const [reason, setReason] = useState("");             // #1251, R9A-1: an admin from the start says why
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [fortyTwo, setFortyTwo] = useState("");
  const [label, setLabel] = useState<"GUEST" | "PARTNER">("GUEST");
  const [firstPassword] = useState(password);
  // IV17-2 (#1385, PT-33): what was typed isn't dropped by Esc, Back or Cancel without asking
  const guard = useDiscardGuard({
    changed: differs({ username, displayName, email, password, admin, reason, fortyTwo, label },
      { username: "", displayName: "", email: "", password: firstPassword, admin: false, reason: "", fortyTwo: "", label: "GUEST" }),
    line: "The account won't be created.", close: onClose,
  });
  // #1704: the server's field errors at their inputs, in these words (TO REVIEW where the issue gives none)
  const failures = useFieldFailures({
    words: {
      username: { required: "Enter a Clubroom name.", tooLong: "Use 30 characters or fewer." },
      displayName: { required: "Enter their name.", tooLong: "Use 100 characters or fewer." },
      email: { invalid: "Enter an email address, like ana@example.com.", tooLong: "Use 320 characters or fewer." },
      temporaryPassword: { tooLong: "Use 128 characters or fewer." },
      expectedFortyTwoLogin: { tooLong: "Use 64 characters or fewer." },
    },
    codes: {
      INVALID_LOGIN: ["username", "Use 3 to 30 lowercase letters, digits, dots, dashes or underscores, starting with a letter or digit."],
      LOGIN_TAKEN: ["username", "That Clubroom name is taken."],
      INVALID_FORTY_TWO_LOGIN: ["expectedFortyTwoLogin", "Use their 42 login: lowercase letters, digits and dashes."],
      FORTY_TWO_LINKED_ELSEWHERE: ["expectedFortyTwoLogin", "Another account is already linked to this 42 login."],
      FORTY_TWO_ALREADY_EXPECTED: ["expectedFortyTwoLogin", "Another account is already prepared for this 42 login."],
    },
    ids: { username: "new-username", displayName: "new-display-name", email: "new-email", temporaryPassword: "new-password", expectedFortyTwoLogin: "new-forty-two" },
  });

  function onCreate() {
    const missing = { username: !username.trim(), displayName: !displayName.trim(), password: password.length < 10 };
    setTried(true);
    const first = missing.username ? "new-username" : missing.displayName ? "new-display-name" : missing.password ? "new-password" : null;
    if (first) { document.getElementById(first)?.focus(); return; }
    if (admin) {
      const problem = reasonProblem(reason);
      if (problem) {
        setReasonError(problem);
        document.getElementById("new-admin-reason")?.focus();
        return;
      }
    }
    create.mutate({ username: username.trim(), displayName: displayName.trim(), email: email.trim() || undefined, temporaryPassword: password, admin, label,
      ...(admin ? { reason: reason.trim() } : {}),
      ...(fortyTwo.trim() ? { expectedFortyTwoLogin: fortyTwo.trim() } : {}) }, {
      onSuccess: (user) => {
        toast.success(`${isolate(user.displayName)} can now log in as ${isolate(user.login)}.`);
        onClose();
      },
      onError: (error) => { if (!failures.show(error)) toastError(error, "create the account"); },
    });
  }

  return (
    <Dialog open onOpenChange={guard.onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New local account</DialogTitle>
          <DialogDescription>For staff and partners without a 42 account. Give them the login and the temporary password.</DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel htmlFor="new-username">Clubroom name</FieldLabel>
          <Input id="new-username" aria-invalid={(tried && !username.trim()) || undefined} aria-describedby={tried && !username.trim() ? "new-username-error" : undefined} maxLength={30} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={username} onChange={(e) => { setUsername(e.target.value.toLowerCase()); failures.clear("username"); }} placeholder="jose.silva" />
          {tried && !username.trim() && <p id="new-username-error" className="text-xs font-medium text-destructive-ink">Enter a Clubroom name.</p>}
          {username.trim() && failures.errors.username && <FieldError>{failures.errors.username}</FieldError>}
        </Field>
        <Field>
          <FieldLabel htmlFor="new-display-name">Name</FieldLabel>
          <Input id="new-display-name" maxLength={100} value={displayName} onChange={(e) => { setDisplayName(e.target.value); failures.clear("displayName"); }}
                 aria-invalid={(tried && !displayName.trim()) || undefined} aria-describedby={tried && !displayName.trim() ? "new-display-name-error" : undefined} />
          {tried && !displayName.trim() && <p id="new-display-name-error" className="text-xs font-medium text-destructive-ink">Enter their name.</p>}
          {displayName.trim() && failures.errors.displayName && <FieldError>{failures.errors.displayName}</FieldError>}
        </Field>
        <Field>
          <FieldLabel htmlFor="new-email">Email (optional; needed to reset their password and get emails)</FieldLabel>
          <Input id="new-email" type="email" maxLength={320} value={email} onChange={(e) => { setEmail(e.target.value); failures.clear("email"); }} />
          {failures.errors.email && <FieldError>{failures.errors.email}</FieldError>}
        </Field>
        <PasswordField id="new-password" value={password} onChange={(next) => { setPassword(next); failures.clear("temporaryPassword"); }}
                       error={tried && password.length < 10 ? "Use at least 10 characters." : failures.errors.temporaryPassword ?? null} />
        <Field>
          <FieldLabel htmlFor="new-forty-two">Their 42 login (optional)</FieldLabel>
          <Input id="new-forty-two" maxLength={32} autoComplete="off" value={fortyTwo} onChange={(e) => { setFortyTwo(e.target.value.toLowerCase()); failures.clear("expectedFortyTwoLogin"); }} placeholder="jsilva" />
          {failures.errors.expectedFortyTwoLogin && <FieldError>{failures.errors.expectedFortyTwoLogin}</FieldError>}
          <p className="text-xs text-muted-foreground">When they first log in with 42 as that login, they land in this account, with everything you set up.</p>
        </Field>
        <Field>
          <FieldLabel htmlFor="new-label">Label</FieldLabel>
          <ChoiceSelect id="new-label" value={label} onValueChange={(next) => setLabel(next || "GUEST")} className="w-full"
                        options={[{ value: "GUEST", label: "Guest" }, { value: "PARTNER", label: "Partner" }] as const} />
          <p className="text-xs text-muted-foreground">Shown after their name. Once linked to 42, they get 42's label instead (Staff, Alumni or none).</p>
        </Field>
        <label className="flex items-center gap-3 text-sm">
          <Switch checked={admin} onCheckedChange={setAdmin} aria-label="Admin" /> Admin
        </label>
        {admin && (
          <AuditReasonField id="new-admin-reason" value={reason} error={reasonError}
                            onChange={(next) => { setReason(next); setReasonError(null); }} />
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={guard.requestClose}>Cancel</Button>
          {/* AD-3 (PT-30): pressable; what's missing is said at its field */}
          <Button busy={create.isPending} onClick={() => { if (!create.isPending) onCreate(); }}>Create account</Button>
        </DialogFooter>
      </DialogContent>
      {guard.confirm}
    </Dialog>
  );
}

/** E37-S06: "Restore access", after support has checked it's really them. */
function RestoreAccessDialog({ user, onClose }: { user: AdminUser; onClose: () => void }) {
  const restore = useRestoreAccess();
  const [ticket, setTicket] = useState("");
  const [reason, setReason] = useState("");                    // #1525 (AF-10): as every admin power action
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<"SIGN_IN_LINK" | "TEMPORARY_PASSWORD" | null>(null);
  const [temporary, setTemporary] = useState<string | null>(null);
  function choose(method: "SIGN_IN_LINK" | "TEMPORARY_PASSWORD") {
    const problem = reasonProblem(reason);
    if (problem) {
      setReasonError(problem);
      document.getElementById("restore-reason")?.focus();
      return;
    }
    setConfirming(method);
  }
  function run(method: "SIGN_IN_LINK" | "TEMPORARY_PASSWORD") {
    restore.mutate({ userId: user.id ?? "", method, ticket: ticket.trim() || undefined, reason: reason.trim() }, {
      onSuccess: (r) => {
        if (r.temporaryPassword) setTemporary(r.temporaryPassword);
        else { toast.success(`Login link sent to ${r.sentTo}.`); onClose(); }
      },
      onError: () => toast.error("Couldn't restore access. Try again."),
    });
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Restore access</DialogTitle>
          <DialogDescription>Use this only after checking it's really them (see the support macro). The person is told, and it goes in the audit log.</DialogDescription>
        </DialogHeader>
        {temporary ? (
          <div className="space-y-2 text-sm">
            <p className="flex flex-wrap items-center gap-2">Temporary password: <code className="rounded bg-muted px-1.5 py-0.5 font-mono">{temporary}</code>
              {/* PE-28 (#1064): "copy it now" comes with a way to */}
              <Button type="button" variant="outline" size="sm"
                      onClick={() => void navigator.clipboard?.writeText(temporary).then(() => toast.success("Password copied."), () => toast.error("Couldn't copy. Select the password and copy it."))}>Copy</Button></p>
            <p className="text-muted-foreground">Copy it now: it won't be shown again. Share it with them privately, never in a public channel.</p>
            <DialogFooter><Button onClick={onClose}>Done</Button></DialogFooter>
          </div>
        ) : confirming ? (
          <div className="space-y-3 text-sm">
            <p>{confirming === "SIGN_IN_LINK"
              ? `Send a one-time login link to ${user.email}? It works once, for 30 minutes.`
              : "They'll have to choose a new password right after logging in. Share it with them privately, never in a public channel."}</p>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setConfirming(null)}>Back</Button>
              <Button busy={restore.isPending} onClick={() => { if (!restore.isPending) run(confirming); }}>{confirming === "SIGN_IN_LINK" ? "Send link" : "Set temporary password"}</Button>
            </DialogFooter>
          </div>
        ) : (
          <div className="space-y-3">
            <Field>
              <FieldLabel htmlFor="restore-ticket">Request (optional)</FieldLabel>
              <Input id="restore-ticket" placeholder="T-214" value={ticket} onChange={(e) => setTicket(e.target.value)} maxLength={20} />
            </Field>
            <AuditReasonField id="restore-reason" value={reason} error={reasonError} onChange={(value) => { setReason(value); setReasonError(null); }} />
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" aria-disabled={!user.email || undefined} aria-describedby={user.email ? undefined : "restore-no-email"}
                      onClick={() => { if (user.email) choose("SIGN_IN_LINK"); }}>Send a login link</Button>
              <Button variant="outline" onClick={() => choose("TEMPORARY_PASSWORD")}>Set a temporary password</Button>
            </div>
            {/* AD-3: the reason as text, tied to the button, not only a tooltip */}
            {!user.email && <p id="restore-no-email" className="text-xs text-muted-foreground">No email on this account.</p>}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** E37-S02: the 42 login an account is prepared for; empty clears it. */
function PrepareFortyTwoDialog({ user, onClose }: { user: AdminUser; onClose: () => void }) {
  const expect = useExpectFortyTwoLogin();
  const [login, setLogin] = useState(user.expectedFortyTwoLogin ?? "");
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Prepare <bdi translate="no">{user.displayName}</bdi> for 42</DialogTitle>
          <DialogDescription>When they first log in with 42 as that login, they land in this account and it's linked. Leave it empty to stop waiting.</DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel htmlFor="prepare-forty-two">42 login</FieldLabel>
          <Input id="prepare-forty-two" maxLength={32} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={login} onChange={(e) => setLogin(e.target.value.toLowerCase())} />
        </Field>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button busy={expect.isPending} onClick={() => expect.mutate({ userId: user.id ?? "", login: login.trim() }, {
            onSuccess: () => { toast.success(login.trim() ? `Waiting for ${isolate(login.trim())} to log in with 42.` : "No longer waiting for a 42 login."); onClose(); },
            onError: (e) => toastError(e, "save the 42 login"),
          })}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** U-21, #496: the audit log's reason, required: what every admin power action asks for. */
function AuditReasonField({ id, value, error, onChange }: { id: string; value: string; error: string | null; onChange: (value: string) => void }) {
  const length = textLength(value.trim());
  return (
    <Field>
      <FieldLabel htmlFor={id}>{AUDIT_REASON.label} (required)</FieldLabel>
      <Textarea id={id} rows={2} placeholder={AUDIT_REASON.placeholder} value={value} aria-required aria-invalid={!!error || undefined}
                aria-describedby={[error && `${id}-error`, `${id}-hint`, counterShown(length, REASON_LIMIT) && `${id}-count`].filter(Boolean).join(" ")}
                onChange={(e) => onChange(e.target.value)} />
      {error && <p id={`${id}-error`} className="text-xs font-medium text-destructive-ink">{error}</p>}
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">{AUDIT_REASON.hint}</p>
      <CharacterCount id={`${id}-count`} length={length} limit={REASON_LIMIT} />
    </Field>
  );
}

/** The reason's problem, or null: none given, or over the limit. */
const reasonProblem = (reason: string) => !reason.trim() ? REASON_MISSING : overLimitError(textLength(reason.trim()), REASON_LIMIT);

function ResetPasswordDialog({ user, onClose }: { user: AdminUser; onClose: () => void }) {
  const queryClient = useQueryClient();
  const reset = useResetPassword();
  const [password, setPassword] = useState(() => temporaryPassword());
  const [reason, setReason] = useState("");                       // #496: an admin's power action says why
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  function onReset() {
    // PT-30: the button stays enabled; what's wrong is said at its field, which gets focus
    if (password.length < 10) {
      setPasswordError("Use at least 10 characters.");
      document.getElementById("reset-password")?.focus();
      return;
    }
    const problem = reasonProblem(reason);
    if (problem) {
      setReasonError(problem);
      document.getElementById("reset-password-reason")?.focus();
      return;
    }
    reset.mutate({ userId: user.id ?? "", temporaryPassword: password, reason: reason.trim() }, {
      onSuccess: () => {
        toast.success(`${isolate(user.displayName)} logs in with the new password.`);
        onClose();
      },
      // #1525: a page from before someone became an admin: the server's refusal in words, and the people read again
      onError: (error) => {
        toastError(error, "reset the password", {
          known: { ADMIN_ACCOUNT: `${isolate(firstName(user))} is an admin, so their password can only be reset by Clubroom's owner.` },
        });
        if (error instanceof ApiError && error.code === "ADMIN_ACCOUNT") {
          void queryClient.invalidateQueries({ queryKey: adminKeys.all() });
          onClose();
        }
      },
    });
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          {/* RA-1 (#496) */}
          <DialogTitle>Reset <bdi translate="no">{user.displayName}</bdi>'s password?</DialogTitle>
          <DialogDescription>
            {/* AR-1 (#1880): an email only goes where there's an address; without one the admin is who tells them */}
            They're logged out everywhere, and they log in with the temporary password you give them.{" "}
            {user.email ? `${isolate(firstName(user))} gets an email.`
              : `${isolate(firstName(user))} has no email, so give them the new password yourself.`}
          </DialogDescription>
        </DialogHeader>
        <PasswordField id="reset-password" value={password} error={passwordError} onChange={(next) => { setPassword(next); setPasswordError(null); }} />
        <AuditReasonField id="reset-password-reason" value={reason} error={reasonError}
                          onChange={(next) => { setReason(next); setReasonError(null); }} />
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button busy={reset.isPending} onClick={onReset}>Reset password</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** U-16: Automatic follows 42 (Staff, Alumni) or the local label; any other choice overrides it. */
const LABEL_CHOICES = [
  { value: "", label: "Label: automatic" }, { value: "STAFF", label: "Label: Staff" }, { value: "ALUMNI", label: "Label: Alumni" },
  { value: "GUEST", label: "Label: Guest" }, { value: "PARTNER", label: "Label: Partner" }, { value: "NONE", label: "No label" },
] as const;

function LabelChoice({ user }: { user: AdminUser }) {
  const override = useOverrideLabel();
  return (
    <ChoiceSelect aria-label={`Label of ${isolate(user.displayName ?? user.login)}`} value={user.labelOverride ?? ""} disabled={override.isPending}
                  onValueChange={(labelOverride) => override.mutate({ userId: user.id ?? "", labelOverride }, { onError: (err) => toastError(err, "change the label") })}
                  options={LABEL_CHOICES} />
  );
}

/** U-15: follow the platform's setting, or show or hide this person's 42 login whatever it says (locks their switch). */
function FortyTwoLoginChoice({ user }: { user: AdminUser }) {
  const change = useFortyTwoLoginVisibility();
  return (
    <select aria-label={`42 login of ${isolate(user.displayName ?? user.login)}`} value={user.fortyTwoLoginVisibility ?? ""} disabled={change.isPending}
            onChange={(e) => change.mutate({ userId: user.id ?? "", visibility: e.target.value as "" | "SHOWN" | "HIDDEN" },
              { onError: (err) => toastError(err, "change who sees the 42 login") })}
            className="h-8 rounded-md border bg-background px-2 text-sm pointer-coarse:h-11">   {/* LY5-1 (#1814): 44 px on touch */}
      <option value="">42 login: as in Settings</option>
      <option value="SHOWN">42 login: always shown</option>
      <option value="HIDDEN">42 login: hidden</option>
    </select>
  );
}
