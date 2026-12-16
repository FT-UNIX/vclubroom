import { useQueryClient } from "@tanstack/react-query";
import { focusFirstInvalid } from "@/shared/lib/focusFirstInvalid";
import { ErrorState } from "@/shared/ui/ErrorState";
import { useEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/shared/ui/dialog";
import { toast } from "sonner";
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
import { useSignInMethods } from "./SignInMethodsCard";
import { useMe } from "./useMe";
import { toastError } from "@/shared/ui/toastError";
import { ApiError, failureText } from "@/shared/api/errors";
import { ConfirmResumeNote } from "./confirmResume";
import { aboutThePassword, PasswordLine } from "./PasswordPaused";
import { copyText } from "@/shared/lib/copyText";

/**
 * Settings › Account and security (E23-S01): an authenticator app as a second factor. Turning it on shows a QR code (made in the
 * browser: the secret never goes to another site) and the key to type, then needs one code from the app. The recovery
 * codes are shown once, right after.
 */
export function TwoFactorPanel({ onCodesSaved }: { onCodesSaved?: () => void } = {}) {
  const { data: status, isPending, isError, refetch, isRefetching } = useTwoFactorStatus();
  const queryClient = useQueryClient();
  // #1188: the start step's password goes along with the new authenticator's first code
  const [setup, setSetup] = useState<{ setup: TwoFactorSetup; password?: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  // A2-26, A2-27 (#1778): each step replaces the one before, the pressed button with it, so focus goes to the new
  // step's opening line (the codes are heard at once), and Cancel goes back to Turn on; never on the first load
  const stage = codes ? "codes" : setup ? "setup" : status?.enabled ? "enabled" : status ? "start" : null;
  const box = useRef<HTMLDivElement>(null);
  const shown = useRef<string | null>(null);
  useEffect(() => {
    const was = shown.current;
    shown.current = stage;
    if (!was || !stage || was === stage) return;
    box.current?.querySelector<HTMLElement>("[data-step-start]")?.focus();
  }, [stage]);
  return <div ref={box} className="contents">{panel()}</div>;

  function panel() {
  if (isPending) return <Skeleton className="h-24" />;
  // FR-E1, AS-1 (#1708): never "isn't available" when the check itself failed: the shared compact error
  if (isError && !status) return <ErrorState compact what="your two-factor login" onRetry={refetch} retrying={isRefetching} />;
  if (codes) {
    // Only now: an administrator's setup screen (AdminSetupGate) goes away when "me" says it's done.
    return <RecoveryCodes codes={codes} onDone={() => { setCodes(null); void queryClient.invalidateQueries({ queryKey: ["me"] }); onCodesSaved?.(); }} />;
  }
  if (!status?.available) {
    return <p className="text-sm text-muted-foreground">Two-factor login isn't available yet.</p>;
  }
  if (setup) {
    return <SetupSteps setup={setup.setup} password={setup.password} onCancel={() => setSetup(null)}
                       onDone={(fresh) => { setSetup(null); setCodes(fresh); }} />;
  }
  if (status.enabled) return <EnabledState enabledAt={status.enabledAt} left={status.recoveryCodesLeft ?? 0} onNewCodes={setCodes} />;
  return <StartButton onStarted={(started, password) => setSetup({ setup: started, password })} />;
  }
}

/**
 * #376: an account with a password confirms it first, so someone at an open browser can't turn on their own
 * authenticator. An account without one (Login with 42) needs a recent sign-in, and is offered one.
 */
function StartButton({ onStarted }: { onStarted: (setup: TwoFactorSetup, password?: string) => void }) {
  const start = useStartTwoFactor();
  const { data: me } = useMe();
  const [password, setPassword] = useState("");
  const [empty, setEmpty] = useState(false);                             // #404: an empty password is stopped here
  const { data: methods } = useSignInMethods();
  // E47-S01: a 42 account can have a password too (E37-S01), and then the server asks for it
  const hasPassword = methods?.passwordSet ?? me?.provider === "LOCAL";
  const shown = empty || aboutThePassword(start.error);
  const run = () => {
    if (start.isPending) return;
    if (hasPassword && !password) { setEmpty(true); focusFirstInvalid((document.getElementById("two-factor-password") as HTMLInputElement | null)?.form); return; }   // IV6-3 (#1384)
    start.mutate(hasPassword ? password : undefined, {
      onSuccess: (started) => onStarted(started, hasPassword ? password : undefined),
      // a cancelled confirm says nothing (FC2-7); a wrong or paused password shows under its field
      onError: (error) => { if (!aboutThePassword(error)) toastError(error, "turn on two-factor login"); },
    });
  };
  return (
    <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); run(); }}>
      <ConfirmResumeNote form="two-factor" />
      <p className="text-sm text-muted-foreground">
        Currently off. With an authenticator app (Google Authenticator, Aegis, 1Password, Bitwarden…), logging in also needs a
        code from your phone, so a stolen password isn't enough.
      </p>
      {hasPassword && (
        <Field className="max-w-64">
          <FieldLabel htmlFor="two-factor-password">Your password, to confirm it's you</FieldLabel>
          <Input id="two-factor-password" type="password" autoComplete="current-password" value={password}
                 aria-invalid={shown || undefined} aria-describedby={shown ? "two-factor-password-error" : undefined}
                 onChange={(event) => { setPassword(event.target.value); setEmpty(false); }} />
          <PasswordLine id="two-factor-password-error" empty={empty} error={start.error} />
        </Field>
      )}
      <Button type="submit" data-step-start="" busy={start.isPending}>Turn on two-factor login</Button>
    </form>
  );
}

/** "JBSWY3DPEHPK3PXP" → "JBSW Y3DP EHPK 3PXP", easier to type. */
const grouped = (key: string) => key.match(/.{1,4}/g)?.join(" ") ?? key;

function SetupSteps({ setup, password, onCancel, onDone }: {
  setup: TwoFactorSetup; password?: string; onCancel: () => void; onDone: (codes: string[]) => void;
}) {
  const confirm = useConfirmTwoFactor();
  const [code, setCode] = useState("");
  const [short, setShort] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);   // SR-3 (#1800): a wrong code or the lock, at the field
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
      if (confirm.isPending) return;
      // P1708-1 (#1146's rule): a short code sends focus to the field that needs it, not the button
      if (code.replace(/\s/g, "").length !== 6) { setShort(true); document.getElementById("two-factor-code")?.focus(); return; }
      confirm.mutate({ code, password }, { onSuccess: onDone, onError: (error) => {
        // SR-3 (#1800): what's about the code is said under it, which gets focus (#1146 FC2-4), never a toast that
        // stacks over the form on a phone; anything else (offline, the server) stays a toast
        if (error instanceof ApiError && (error.code === "TWO_FACTOR_CODE_WRONG" || error.code === "TWO_FACTOR_LOCKED")) {
          setRefused(failureText(error, { action: "check the code" }).text || null);
          document.getElementById("two-factor-code")?.focus();
        } else {
          toastError(error, "check the code");
        }
      } });
    }}>
      <ol className="list-decimal space-y-4 pl-5 text-sm">
        <li className="space-y-2">
          <p data-step-start="" tabIndex={-1} className="outline-hidden">Scan this QR code with your authenticator app.</p>
          {qr ? <img src={qr} alt="QR code for your authenticator app" width={192} height={192} className="rounded-md border bg-white" />
              : <Skeleton className="size-48" />}
          <p className="text-muted-foreground">
            Or type this key: <code className="rounded bg-muted px-1 font-mono tracking-wider">{grouped(setup.secret ?? "")}</code>
          </p>
        </li>
        <li>
          <Field className="max-w-48">
            <FieldLabel htmlFor="two-factor-code">Enter the 6-digit code it shows</FieldLabel>
            {/* FM-5 (#1355): no maxLength, so a pasted " 123 456 " isn't cut before its spaces go */}
            <Input id="two-factor-code" inputMode="numeric" autoComplete="one-time-code" value={code}
                   aria-invalid={short || !!refused || undefined} aria-describedby={short || refused ? "two-factor-code-short" : undefined}
                   onChange={(event) => { setCode(event.target.value.replace(/\s/g, "")); setShort(false); setRefused(null); }} />
            {(short || refused) && <p id="two-factor-code-short" role="alert" className="text-sm text-destructive-ink">{short ? "Enter the 6-digit code from your app." : refused}</p>}
          </Field>
        </li>
      </ol>
      <div className="flex gap-2">
        {/* AS-3 (PT-30): Turn on stays pressable; a short code is said at the field, and busy keeps focus */}
        <Button type="submit" busy={confirm.isPending}>Turn on</Button>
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
      <p data-step-start="" tabIndex={-1} className="text-sm outline-hidden">
        <strong>Save these recovery codes</strong> somewhere safe. Each one logs you in once if you lose your phone.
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
  const regenerate = useRegenerateRecoveryCodes();
  const turnOff = useTurnOffTwoFactor();
  // #1188 (SD-2b): both open "Confirm it's you" for the password and a code (or a 42 login and a code), which says a
  // wrong one in place; a cancelled confirm says nothing (FC2-7)
  const makeCodes = () => regenerate.mutate(undefined, {
    onSuccess: onNewCodes,
    onError: (error) => toastError(error, "make new recovery codes"),
  });
  const off = () => turnOff.mutate(undefined, {
    onSuccess: () => toast.success("Two-factor login is off."),
    onError: (error) => toastError(error, "turn off two-factor login"),
  });

  return (
    <div className="space-y-3">
      <ConfirmResumeNote form="two-factor-codes" />
      <ConfirmResumeNote form="two-factor-off" />
      <p data-step-start="" tabIndex={-1} className="text-sm outline-hidden">
        On{enabledAt ? ` since ${formatDate(enabledAt)}` : ""}.{" "}
        <span className={left <= 2 ? "text-destructive" : "text-muted-foreground"}>
          {left === 1 ? "1 recovery code left." : `${left} recovery codes left.`}
        </span>
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" busy={regenerate.isPending} onClick={makeCodes}>New recovery codes</Button>
        <Button variant="outline" busy={turnOff.isPending} onClick={off}>Turn off</Button>
      </div>
    </div>
  );
}
