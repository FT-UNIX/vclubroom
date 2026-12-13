import { KeyRoundIcon, SearchIcon, UserPlusIcon } from "lucide-react";
import { NoResults } from "@/shared/ui/NoResults";
import { useDeferredValue, useState } from "react";
import { useSearchParams, Link } from "@/shared/navigation";
import { toast } from "sonner";
import { useMe } from "@/features/auth";
import { formatDate } from "@/shared/lib/dates";
import { Badge } from "@/shared/ui/badge";
import { Button, buttonVariants } from "@/shared/ui/button";
import { Card, CardContent } from "@/shared/ui/card";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/shared/ui/dialog";
import { Field, FieldLabel } from "@/shared/ui/field";
import { FieldMessage, FILL_IN, atLeast, invalidProps, useFormCheck } from "@/shared/ui/formCheck";
import { Input } from "@/shared/ui/input";
import { toastError } from "@/shared/ui/toastError";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Skeleton } from "@/shared/ui/skeleton";
import { Switch } from "@/shared/ui/switch";
import { type AdminUser, useAdminUsers, useCreateUser, useResetPassword, useResetUserTwoFactor, useRevokeUserTokens, useUpdateUser, useExpectFortyTwoLogin, useRestoreAccess, useFortyTwoLoginVisibility, useOverrideLabel } from "./api";
import { temporaryPassword } from "./temporaryPassword";
import { AccountLabel } from "@/shared/ui/AccountLabel";
import { ChoiceSelect } from "@/shared/ui/select";
import { failedLoad } from "@/shared/ui/failedLoad";
import { copyText } from "@/shared/lib/copyText";

type Confirm = { title: string; description: string; label: string; run: (reason?: string) => Promise<unknown>; withReason?: boolean } | null;

/**
 * /admin/people, formerly /admin/users (E15-S02, E34-S06): every account, searchable. Admins create local accounts (D-09), make or unmake admins,
 * disable or enable accounts, and reset local passwords. Each change logs that person out everywhere (BR-24).
 * Your own row has no actions: another admin changes your role or status.
 */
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

  function ask(user: AdminUser, change: { platformRole?: "USER" | "ADMIN"; status?: "ACTIVE" | "DISABLED" }, label: string) {
    const name = user.displayName ?? user.login;
    const [title, description] = change.status === "DISABLED"
      ? [`Disable ${name}?`, "They are logged out everywhere and can't log in until an admin enables the account. Their clubs and posts stay."]
      : change.platformRole === "ADMIN"
        ? [`Make ${name} an admin?`, "They are logged out everywhere, and have admin rights when they log in again."]
        : [`Remove ${name}'s admin rights?`, "They are logged out everywhere, and log in again as a regular user."];
    const withReason = change.status === "DISABLED" || change.platformRole === "USER";          // U-21
    setConfirm({ title, description, label, withReason, run: (reason) => update.mutateAsync({ userId: user.id ?? "", ...change, reason }) });
  }

  return (
    <>
      <PageHeader title="People" actions={<Button onClick={() => setCreating(true)}><UserPlusIcon aria-hidden="true" /> New local account</Button>} />
      <div className="relative mb-4 max-w-sm">
        <SearchIcon className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input aria-label="Search users" placeholder="Login, name or email" className="pl-8" value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
      {isPending && <Skeleton className="h-24" />}
      {failedLoad(users, "people")}
      {data?.items?.length === 0 && <NoResults query={query} onClear={query ? () => setQuery("") : undefined} />}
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
                        ? <Badge variant="outline" title="Signs in with an authenticator app too">Second factor</Badge>
                        : user.role === "ADMIN" && <Badge variant="destructive" title="No admin rights until it's set up">No second factor</Badge>}
                      {user.expectedFortyTwoLogin && (
                        <Badge variant="outline" title="Their first Login with 42 with this login lands in this account">Waiting for 42: {user.expectedFortyTwoLogin}</Badge>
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
                  {!self && !user.mergedIntoHandle && (
                    <div className="flex flex-wrap gap-1">
                      {user.role === "ADMIN"
                        ? <Button variant="outline" size="sm" onClick={() => ask(user, { platformRole: "USER" }, "Remove admin")}>Remove admin</Button>
                        : <Button variant="outline" size="sm" onClick={() => ask(user, { platformRole: "ADMIN" }, "Make admin")}>Make admin</Button>}
                      {disabled
                        ? <Button variant="outline" size="sm" onClick={() => update.mutate({ userId: user.id ?? "", status: "ACTIVE" }, { onError: (e) => toast.error(e.message) })}>Enable</Button>
                        : <Button variant="outline" size="sm" onClick={() => ask(user, { status: "DISABLED" }, "Disable account")}>Disable</Button>}
                      {user.provider === "LOCAL" && (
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
                      {!disabled && (
                        <Link to={`/admin/people/${user.id}/merge`} className={buttonVariants({ variant: "ghost", size: "sm" })}>Merge an account in</Link>
                      )}
                      <Button variant="ghost" size="sm" onClick={() => setConfirm({
                        title: `Revoke ${user.displayName ?? user.login}'s tokens?`,
                        description: "Every personal access token they made stops working at once. Their scripts and apps need new ones.",
                        label: "Revoke tokens",
                        withReason: true,
                        run: (reason) => revokeTokens.mutateAsync({ userId: user.id ?? "", reason: reason ?? "" }),
                      })}>Revoke tokens</Button>
                      {user.twoFactorEnabled && (
                        <Button variant="ghost" size="sm" onClick={() => setConfirm({
                          title: `Reset ${user.displayName ?? user.login}'s second factor?`,
                          description: "Their authenticator app and recovery codes stop working, and they sign in with their password alone until they set it up again. They get an email saying so. Only do this when they've lost their phone and you're sure it's them asking."
                            + (user.role === "ADMIN" ? " As an administrator, they'll have to set it up again before using admin rights." : ""),
                          label: "Reset second factor",
                          withReason: true,
                          run: (reason) => resetTwoFactor.mutateAsync({ userId: user.id ?? "", reason: reason ?? "" }),
                        })}>Reset second factor</Button>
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
      <ConfirmDialog open={confirm !== null} title={confirm?.title ?? ""} description={confirm?.description ?? ""}
                     confirmLabel={confirm?.label ?? ""} withReason={confirm?.withReason} onConfirm={(reason) => confirm!.run(reason)}
                     onClose={() => setConfirm(null)} />
    </>
  );
}

/** A temporary password field: generated, shown, and copied with a click so the admin can pass it on. */
function PasswordField({ id, value, onChange, error }: { id: string; value: string; onChange: (value: string) => void; error?: string }) {
  return (
    <Field>
      <FieldLabel htmlFor={id}>Temporary password</FieldLabel>
      <div className="flex gap-2">
        <Input id={id} value={value} onChange={(e) => onChange(e.target.value)} className="font-mono" {...invalidProps(id, error, true)} />
        <Button type="button" variant="outline" onClick={() => onChange(temporaryPassword())}>Generate</Button>
        <Button type="button" variant="ghost" disabled={!value}
                onClick={() => void copyText(value, "Password", { select: id })}>Copy</Button>
      </div>
      <FieldMessage id={id} error={error} hint="At least 10 characters. They change it in Settings after logging in." />
    </Field>
  );
}

function CreateAccountDialog({ onClose }: { onClose: () => void }) {
  const create = useCreateUser();
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState(() => temporaryPassword());
  const [admin, setAdmin] = useState(false);
  const [fortyTwo, setFortyTwo] = useState("");
  const [label, setLabel] = useState<"GUEST" | "PARTNER">("GUEST");
  // PT-30 (IV6-1): Create account stays enabled; a press says what's missing at the field and focuses it
  const form = useFormCheck(() => ({
    username: username.trim() ? undefined : FILL_IN,
    displayName: displayName.trim() ? undefined : FILL_IN,
    password: password.length < 10 ? atLeast(10) : undefined,
  }));
  const busy = create.isPending;

  function onCreate(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !form.submit()) return;
    create.mutate({ username: username.trim(), displayName: displayName.trim(), email: email.trim() || undefined, temporaryPassword: password, admin, label,
      ...(fortyTwo.trim() ? { expectedFortyTwoLogin: fortyTwo.trim() } : {}) }, {
      onSuccess: (user) => {
        toast.success(`${user.displayName} can now log in as ${user.login}.`);
        onClose();
      },
      onError: (error) => toastError(error, "create the account"),
    });
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New local account</DialogTitle>
          <DialogDescription>For staff and partners without a 42 account. Give them the login and the temporary password.</DialogDescription>
        </DialogHeader>
        <form ref={form.ref} noValidate onSubmit={onCreate} className="contents">
        <Field>
          <FieldLabel htmlFor="new-username">Login</FieldLabel>
          <Input id="new-username" maxLength={30} autoComplete="off" value={username} onChange={(e) => setUsername(e.target.value.toLowerCase())} placeholder="jose.silva`"
                 {...invalidProps("new-username", form.errors.username)} />
          <FieldMessage id="new-username" error={form.errors.username} />
        </Field>
        <Field>
          <FieldLabel htmlFor="new-display-name">Name</FieldLabel>
          <Input id="new-display-name" maxLength={100} value={displayName} onChange={(e) => setDisplayName(e.target.value)}
                 {...invalidProps("new-display-name", form.errors.displayName)} />
          <FieldMessage id="new-display-name" error={form.errors.displayName} />
        </Field>
        <Field>
          <FieldLabel htmlFor="new-email">Email (optional, for notifications)</FieldLabel>
          <Input id="new-email" type="email" maxLength={320} value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <PasswordField id="new-password" value={password} onChange={setPassword} error={form.errors.password} />
        <Field>
          <FieldLabel htmlFor="new-forty-two">Their 42 login (optional)</FieldLabel>
          <Input id="new-forty-two" maxLength={32} autoComplete="off" value={fortyTwo} onChange={(e) => setFortyTwo(e.target.value.toLowerCase())} placeholder="jsilva" />
          <p className="text-xs text-muted-foreground">Their first Login with 42 with this login lands in this account, with everything you set up.</p>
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
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" aria-disabled={busy || undefined}>{busy ? "Creating…" : "Create account"}</Button>
        </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** E37-S06: "Restore access", after support has checked it's really them. */
function RestoreAccessDialog({ user, onClose }: { user: AdminUser; onClose: () => void }) {
  const restore = useRestoreAccess();
  const [ticket, setTicket] = useState("");
  const [confirming, setConfirming] = useState<"SIGN_IN_LINK" | "TEMPORARY_PASSWORD" | null>(null);
  const [temporary, setTemporary] = useState<string | null>(null);
  function run(method: "SIGN_IN_LINK" | "TEMPORARY_PASSWORD") {
    restore.mutate({ userId: user.id ?? "", method, ticket: ticket.trim() || undefined }, {
      onSuccess: (r) => {
        if (r.temporaryPassword) setTemporary(r.temporaryPassword);
        else { toast.success(`Sign-in link sent to ${r.sentTo}.`); onClose(); }
      },
      onError: (e) => toast.error(e.message),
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
            <p>Temporary password: <code className="rounded bg-muted px-1.5 py-0.5 font-mono">{temporary}</code></p>
            <p className="text-muted-foreground">Copy it now: it won't be shown again. Share it with them privately, never in a public channel.</p>
            <DialogFooter><Button onClick={onClose}>Done</Button></DialogFooter>
          </div>
        ) : confirming ? (
          <div className="space-y-3 text-sm">
            <p>{confirming === "SIGN_IN_LINK"
              ? `Send a one-time sign-in link to ${user.email}? It works once, for 30 minutes.`
              : "They'll have to choose a new password right after logging in. Share it with them privately, never in a public channel."}</p>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setConfirming(null)}>Back</Button>
              <Button disabled={restore.isPending} onClick={() => run(confirming)}>{confirming === "SIGN_IN_LINK" ? "Send link" : "Set temporary password"}</Button>
            </DialogFooter>
          </div>
        ) : (
          <div className="space-y-3">
            <Field>
              <FieldLabel htmlFor="restore-ticket">Ticket (optional)</FieldLabel>
              <Input id="restore-ticket" placeholder="T-123" value={ticket} onChange={(e) => setTicket(e.target.value)} maxLength={20} />
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" disabled={!user.email} title={user.email ? undefined : "No email on this account"}
                      onClick={() => setConfirming("SIGN_IN_LINK")}>Send a sign-in link</Button>
              <Button variant="outline" onClick={() => setConfirming("TEMPORARY_PASSWORD")}>Set a temporary password</Button>
            </div>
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
          <DialogTitle>Prepare {user.displayName} for 42</DialogTitle>
          <DialogDescription>Their first Login with 42 with this login lands in this account and links it. Leave it empty to stop waiting.</DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel htmlFor="prepare-forty-two">42 login</FieldLabel>
          <Input id="prepare-forty-two" maxLength={32} autoComplete="off" value={login} onChange={(e) => setLogin(e.target.value.toLowerCase())} />
        </Field>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={expect.isPending} onClick={() => expect.mutate({ userId: user.id ?? "", login: login.trim() }, {
            onSuccess: () => { toast.success(login.trim() ? `Waiting for ${login.trim()} to log in with 42.` : "No longer waiting for a 42 login."); onClose(); },
            onError: (e) => toast.error(e.message),
          })}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ResetPasswordDialog({ user, onClose }: { user: AdminUser; onClose: () => void }) {
  const reset = useResetPassword();
  const [password, setPassword] = useState(() => temporaryPassword());
  const form = useFormCheck(() => ({ password: password.length < 10 ? atLeast(10) : undefined }));   // PT-30 (IV6-1)
  const busy = reset.isPending;

  function onReset(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !form.submit()) return;
    reset.mutate({ userId: user.id ?? "", temporaryPassword: password }, {
      onSuccess: () => {
        toast.success(`${user.displayName} logs in with the new password.`);
        onClose();
      },
      onError: (error) => toastError(error, "reset the password"),
    });
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Reset {user.displayName}'s password</DialogTitle>
          <DialogDescription>They are logged out everywhere and log in with this temporary password.</DialogDescription>
        </DialogHeader>
        <form ref={form.ref} noValidate onSubmit={onReset} className="contents">
        <PasswordField id="reset-password" value={password} onChange={setPassword} error={form.errors.password} />
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" aria-disabled={busy || undefined}>{busy ? "Setting…" : "Set password"}</Button>
        </DialogFooter>
        </form>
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
    <ChoiceSelect aria-label={`Label of ${user.displayName ?? user.login}`} value={user.labelOverride ?? ""} disabled={override.isPending}
                  onValueChange={(labelOverride) => override.mutate({ userId: user.id ?? "", labelOverride }, { onError: (err) => toast.error(err.message) })}
                  options={LABEL_CHOICES} />
  );
}

/** U-15: follow the platform's setting, or show or hide this person's 42 login whatever it says (locks their switch). */
function FortyTwoLoginChoice({ user }: { user: AdminUser }) {
  const change = useFortyTwoLoginVisibility();
  return (
    <select aria-label={`42 login of ${user.displayName ?? user.login}`} value={user.fortyTwoLoginVisibility ?? ""} disabled={change.isPending}
            onChange={(e) => change.mutate({ userId: user.id ?? "", visibility: e.target.value as "" | "SHOWN" | "HIDDEN" },
              { onError: (err) => toast.error(err.message) })}
            className="h-8 rounded-md border bg-background px-2 text-sm">
      <option value="">42 login: as in Settings</option>
      <option value="SHOWN">42 login: always shown</option>
      <option value="HIDDEN">42 login: hidden</option>
    </select>
  );
}
