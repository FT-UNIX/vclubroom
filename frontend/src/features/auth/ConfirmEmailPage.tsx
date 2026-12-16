import { useMutation, useQuery } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { usePageTitle } from "@/shared/lib/usePageTitle";
import { Link, useSearchParams } from "@/shared/navigation";
import { Button, buttonVariants } from "@/shared/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";
import { Skeleton } from "@/shared/ui/skeleton";
import { resendFailedLine } from "./emailConfirmation";
import { useMe } from "./useMe";

/**
 * /confirm-email?token= (#1338, AE-1): the link in "Confirm your Clubroom email". Opening it only reads what the link
 * would confirm (GET, which never writes); the address is confirmed when the person presses Confirm. So a mail
 * scanner that opens and renders links can't use one up (#1338's security review). Works logged out. Copy: design lead.
 */
export function ConfirmEmailPage() {
  usePageTitle("Confirm your email");
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const { data: me } = useMe();
  const preview = useQuery({
    queryKey: ["email-confirmation", token],
    queryFn: async () => (await api.GET("/api/public/email-confirmation", { params: { query: { token } } })).data,
    enabled: !!token,
    retry: false,
  });
  const confirm = useMutation({
    mutationFn: async () => (await api.POST("/api/public/email-confirmation", { body: { token } })).data,
  });
  const resend = useMutation({ mutationFn: async () => { await api.POST("/api/me/email/confirmation"); } });
  const failure = confirm.error ?? preview.error;
  const code = failure instanceof ApiError ? failure.code : undefined;
  const onward = me
    ? <Link to="/" className={buttonVariants()}>{me.adminSetup ? "Continue setting up" : "Continue"}</Link>
    : <Link to="/login" className={buttonVariants()}>Log in</Link>;
  // F445-1: 1.5.0 has no email section in Settings, so a link that can't confirm offers a new one right here. Not
  // once the address is confirmed (a used link, say): there's nothing left to send.
  const newLink = !me ? <><p className="text-sm">Log in to send a new one.</p>{onward}</>
    : me.emailConfirmed ? onward
    : resend.isSuccess ? <p role="status" className="text-sm">Check {me.email}. We sent a new link.</p> : (
      <div className="space-y-2">
        <Button busy={resend.isPending} onClick={() => { if (!resend.isPending) resend.mutate(); }}>
          {resend.isPending ? "Sending…" : "Send a new link"}
        </Button>
        {resend.isError && <p role="alert" className="text-sm text-destructive-ink">{resendFailedLine(resend.error, !!me.adminSetup)}</p>}
      </div>
    );

  let title: string;
  let line: string | null = null;
  let action = onward;
  if (!token || code === "EMAIL_CONFIRMATION_NOT_FOUND") {
    title = "This link doesn't work.";
    line = "Use the latest email we sent, or send a new link.";
    action = newLink;
  } else if (preview.isPending) {
    return <div className="mx-auto max-w-md py-10"><Skeleton className="h-32" /></div>;
  } else if (confirm.isSuccess) {
    title = `Email confirmed. Clubroom mail now goes to ${confirm.data?.email ?? "your address"}.`;
  } else if (code === "EMAIL_CONFIRMATION_REPLACED") {
    title = "A newer link was sent. Use the latest email.";
  } else if (code === "EMAIL_CONFIRMATION_USED") {
    title = "This link was already used.";
    line = me?.emailConfirmed ? "Your email is already confirmed." : "If your email still isn't confirmed, send a new link.";
    action = newLink;
  } else if (code === "EMAIL_CONFIRMATION_EXPIRED") {
    title = "This link has expired.";
    line = "Links work for 24 hours.";
    action = newLink;
  } else if (preview.isSuccess && !confirm.isError) {
    // design lead (account-emails.md): the server masks the address (first letter, •••, the full domain)
    const { email, handle } = preview.data ?? {};
    title = "Confirm your email";
    line = email && handle ? `Confirm ${email} for @${handle}?` : null;
    action = (
      <Button busy={confirm.isPending} onClick={() => confirm.mutate()}>{confirm.isPending ? "Confirming…" : "Confirm email"}</Button>
    );
  } else if (preview.isError && !code) {
    title = "Couldn't load this link.";
    line = "Try again in a few minutes.";
    action = <Button onClick={() => void preview.refetch()}>Try again</Button>;
  } else {
    title = "Couldn't confirm your email.";
    line = "Try again in a few minutes.";
    action = <Button onClick={() => confirm.mutate()}>Try again</Button>;
  }

  return (
    <div className="mx-auto max-w-md py-10">
      <Card>
        <CardHeader>
          <CardTitle className="text-xl"><h1>{title}</h1></CardTitle>
          {line && <CardDescription>{line}</CardDescription>}
        </CardHeader>
        <CardContent className="space-y-3">{action}</CardContent>
      </Card>
    </div>
  );
}
