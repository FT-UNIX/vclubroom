import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/shared/ui/dialog";
import { toast } from "sonner";
import { ApiError } from "@/shared/api/errors";
import { formatDate } from "@/shared/lib/dates";
import { useLeaveGuard } from "@/shared/navigation";
import { Button } from "@/shared/ui/button";
import { Field, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { Skeleton } from "@/shared/ui/skeleton";
import {
  type TwoFactorSetup,
  useConfirmTwoFactor,
  useRegenerateRecoveryCodes,
  useStartTwoFactor,
  useTurnOffTwoFactor,
  useTwoFactorStatus,
} from "./twoFactor";
import { CodeField, codeReady, notReadyWords } from "./CodeField";
import { logout } from "./logout";
import { useSignInMethods } from "./SignInMethodsCard";
import { useMe } from "./useMe";
import { copyText } from "@/shared/lib/copyText";

/**
 * Settings › Security (E23-S01): an authenticator app as a second factor. Turning it on shows a QR code (made in the
 * browser: the secret never goes to another site) and the key to type, then needs one code from the app. The recovery
 * codes are shown once, right after.
 */
export function TwoFactorPanel({ onCodesSaved }: { onCodesSaved?: () => void } = {}) {
  const { data: status, isPending, isError, refetch, isRefetching } = useTwoFactorStatus();
  const queryClient = useQueryClient();
  const [setup, setSetup] = useState<TwoFactorSetup | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);

  if (isPending) return <Skeleton className="h-24" />;
  // FR-E1: never "isn't available" when the check itself failed
  if (isError && !status) {
    return (
      <p role="alert" className="text-sm">
        Couldn't check two-factor login.{" "}
        <Button variant="link" className="h-auto p-0" aria-disabled={isRefetching || undefined}
                onClick={() => { if (!isRefetching) void refetch(); }}>Try again</Button>
      </p>
    );
  }
  if (codes) {
    // Only now: an administrator's setup screen (AdminSetupGate) goes away when "me" says it's done.
    return <RecoveryCodes codes={codes} onDone={() => { setCodes(null); void queryClient.invalidateQueries({ queryKey: ["me"] }); onCodesSaved?.(); }} />;
  }
  if (!status?.available) {
    return <p className="text-sm text-muted-foreground">Two-factor sign-in isn't available on this server yet.</p>;
  }
  if (setup) {
    return <SetupSteps setup={setup} onCancel={() => setSetup(null)} onDone={(fresh) => { setSetup(null); setCodes(fresh); }} />;
  }
  if (status.enabled) return <EnabledState enabledAt={status.enabledAt} left={status.recoveryCodesLeft ?? 0} onNewCodes={setCodes} />;
  return <StartButton onStarted={setSetup} />;
}

/**
 * #376: an account with a password confirms it first, so someone at an open browser can't turn on their own
 * authenticator. An account without one (Login with 42) needs a recent sign-in, and is offered one.
 */
function StartButton({ onStarted }: { onStarted: (setup: TwoFactorSetup) => void }) {
  const start = useStartTwoFactor();
  const { data: me } = useMe();
  const [password, setPassword] = useState("");
  const [signInAgain, setSignInAgain] = useState(false);
  const { data: methods } = useSignInMethods();
  // E47-S01: a 42 account can have a password too (E37-S01), and then the server asks for it
  const hasPassword = methods?.passwordSet ?? me?.provider === "LOCAL";
  const run = () => start.mutate(hasPassword ? password : undefined, {
    onSuccess: onStarted,
    onError: (error) => {
      if (error instanceof ApiError && error.code === "SIGN_IN_AGAIN") setSignInAgain(true);
      else toast.error(error.message);
    },
  });
  async function reauthenticate() {
    await logout().catch(() => undefined);
    window.location.assign(`/login?returnTo=${encodeURIComponent(window.location.pathname + window.location.search)}`);
  }
  return (
    <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); run(); }}>
      <p className="text-sm text-muted-foreground">
        Currently off. With an authenticator app (Google Authenticator, Aegis, 1Password, Bitwarden…), signing in also needs a
        code from your phone, so a stolen password isn't enough.
      </p>
      {hasPassword && (
        <Field className="max-w-64">
          <FieldLabel htmlFor="two-factor-password">Your password, to confirm it's you</FieldLabel>
          <Input id="two-factor-password" type="password" autoComplete="current-password" value={password}
                 onChange={(event) => setPassword(event.target.value)} />
        </Field>
      )}
      {signInAgain && (
        <p role="alert" className="text-sm">
          For your safety, turning this on needs a login from the last 10 minutes.{" "}
          <Button type="button" variant="link" className="h-auto p-0" onClick={() => void reauthenticate()}>Log in again</Button>
        </p>
      )}
      <Button type="submit" disabled={start.isPending || (hasPassword && !password)}>Turn on two-factor sign-in</Button>
    </form>
  );
}

/** "JBSWY3DPEHPK3PXP" → "JBSW Y3DP EHPK 3PXP", easier to type. */
const grouped = (key: string) => key.match(/.{1,4}/g)?.join(" ") ?? key;

function SetupSteps({ setup, onCancel, onDone }: { setup: TwoFactorSetup; onCancel: () => void; onDone: (codes: string[]) => void }) {
  const confirm = useConfirmTwoFactor();
  const [code, setCode] = useState("");
  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    import("qrcode")                                         // E21-S01-T2: loaded only while setting up, not with the shell
      .then(({ default: QRCode }) => QRCode.toDataURL(setup.otpauthUri ?? "", { margin: 1, width: 192 }))
      .then((url) => { if (current) setQr(url); })
      .catch(() => { if (current) setQr(null); });
    return () => { current = false; };
  }, [setup.otpauthUri]);

  return (
    <form className="space-y-4" onSubmit={(event) => {
      event.preventDefault();
      confirm.mutate(code, { onSuccess: onDone, onError: (error) => toast.error(error.message) });
    }}>
      <ol className="list-decimal space-y-4 pl-5 text-sm">
        <li className="space-y-2">
          <p>Scan this QR code with your authenticator app.</p>
          {qr ? <img src={qr} alt="QR code for your authenticator app" width={192} height={192} className="rounded-md border bg-white" />
              : <Skeleton className="size-48" />}
          <p className="text-muted-foreground">
            Or type this key: <code className="rounded bg-muted px-1 font-mono tracking-wider">{grouped(setup.secret ?? "")}</code>
          </p>
        </li>
        <li>
          <Field className="max-w-48">
            <FieldLabel htmlFor="two-factor-code">Enter the 6-digit code it shows</FieldLabel>
            <Input id="two-factor-code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} value={code}
                   onChange={(event) => setCode(event.target.value)} />
          </Field>
        </li>
      </ol>
      <div className="flex gap-2">
        <Button type="submit" disabled={code.replace(/\s/g, "").length !== 6 || confirm.isPending}>Turn on</Button>
        <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const text = codes.join("\n");
  // E47-S07: they're shown once, so leaving before "I've saved them" asks first (in the app, and on closing the tab)
  const saved = useRef(false);
  const blocker = useLeaveGuard(() => !saved.current);
  function download() {
    const url = URL.createObjectURL(new Blob([`Clubroom recovery codes\n\n${text}\n`], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "clubroom-recovery-codes.txt";
    link.click();
    URL.revokeObjectURL(url);
  }
  return (
    <div className="space-y-3">
      <p className="text-sm">
        <strong>Save these recovery codes</strong> somewhere safe. Each one signs you in once if you lose your phone.
        They won't be shown again.
      </p>
      <ul id="recovery-codes" aria-label="Recovery codes" className="grid max-w-sm grid-cols-2 gap-x-6 gap-y-1 rounded-lg border p-3 font-mono text-sm">
        {codes.map((code) => <li key={code}>{code}</li>)}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => void copyText(text, "Recovery codes", { select: "recovery-codes" })}>Copy</Button>
        <Button variant="outline" onClick={download}>Download</Button>
        <Button onClick={() => { saved.current = true; onDone(); }}>I've saved them</Button>
      </div>
      <Dialog open={blocker.blocked} onOpenChange={(open) => { if (!open) blocker.stay(); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Leave without saving your recovery codes?</DialogTitle>
            <DialogDescription>They won't be shown again. Without them, losing your phone can lock you out.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => blocker.proceed()}>Leave anyway</Button>
            <Button onClick={() => blocker.stay()}>Stay</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function EnabledState({ enabledAt, left, onNewCodes }: { enabledAt?: string; left: number; onNewCodes: (codes: string[]) => void }) {
  const [action, setAction] = useState<"codes" | "off" | null>(null);
  const [code, setCode] = useState("");
  // #1147 (PW-C): the number keypad by default; a recovery code when the phone is lost (#957), the server tells them apart
  const [recovery, setRecovery] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const regenerate = useRegenerateRecoveryCodes();
  const turnOff = useTurnOffTwoFactor();
  const busy = regenerate.isPending || turnOff.isPending;
  const close = () => { setAction(null); setCode(""); setRecovery(false); setProblem(null); };

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (!codeReady(code, recovery)) {
      setProblem(notReadyWords(recovery));
      field.current?.focus();
      return;
    }
    // a wrong code stays, selected, with the reason under the field (PW-C), never only a toast
    const onError = (error: Error) => {
      setProblem(error.message);
      requestAnimationFrame(() => { field.current?.focus(); field.current?.select(); });
    };
    if (action === "codes") {
      regenerate.mutate(code, { onSuccess: (fresh) => { close(); onNewCodes(fresh); }, onError });
    } else {
      turnOff.mutate(code, { onSuccess: () => { close(); toast.success("Two-factor sign-in is off."); }, onError });
    }
  }

  return (
    <div className="space-y-3">
      <p className="text-sm">
        On{enabledAt ? ` since ${formatDate(enabledAt)}` : ""}.{" "}
        <span className={left <= 2 ? "text-destructive" : "text-muted-foreground"}>
          {left === 1 ? "1 recovery code left." : `${left} recovery codes left.`}
        </span>
      </p>
      {action === null ? (
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setAction("codes")}>New recovery codes</Button>
          <Button variant="outline" onClick={() => setAction("off")}>Turn off</Button>
        </div>
      ) : (
        <form className="space-y-3" onSubmit={submit}>
          <div className="max-w-sm">
            <CodeField id="two-factor-current" autoFocus inputRef={field} value={code} error={problem}
                       onChange={(next) => { setCode(next); setProblem(null); }}
                       recovery={recovery} onRecovery={(on) => { setRecovery(on); setCode(""); setProblem(null); }}
                       label={action === "codes" ? "A code from your app, to make new recovery codes" : "A code from your app, to turn it off"}
                       recoveryLabel={action === "codes" ? "A recovery code, to make new ones" : "A recovery code, to turn it off"} />
          </div>
          <div className="flex gap-2">
            <Button type="submit" variant={action === "off" ? "destructive" : "default"} disabled={busy} focusableWhenDisabled
                    aria-busy={busy || undefined}>
              {action === "codes" ? "Make new codes" : "Turn off"}
            </Button>
            <Button type="button" variant="ghost" onClick={close}>Cancel</Button>
          </div>
        </form>
      )}
    </div>
  );
}
