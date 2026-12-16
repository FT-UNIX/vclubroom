import { useMutation } from "@tanstack/react-query";
import { focusFirstInvalid } from "@/shared/lib/focusFirstInvalid";
import { useHydrated } from "@/shared/lib/useHydrated";
import { usePageTitle } from "@/shared/lib/usePageTitle";
import { PAGE_TITLES } from "@/shared/lib/pageTitles";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "@/shared/navigation";
import { api } from "@/shared/api/client";
import { Button, buttonVariants } from "@/shared/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";
import { Field, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { Textarea } from "@/shared/ui/textarea";
import { RadioFieldset, RadioOption } from "@/shared/ui/radio-group";
import { CharacterCount, overLimitError, textLength } from "@/shared/ui/CharacterCount";
import { ApiError, failureLine } from "@/shared/api/errors";

const WHAT = [
  ["NEW_FORTY_TWO_LOGIN", "I'm new and Log in with 42 doesn't work"],
  ["LOST_42", "I lost access to my 42 account"],
  ["NO_PASSWORD", "I never set a password and 42 login doesn't work"],
  ["FORGOT_PASSWORD", "I forgot my password"],
  ["LOST_2FA", "I lost my phone and my recovery codes"],
  ["OTHER", "Something else"],
] as const;

/** /cant-log-in (E37-S06): a support ticket for someone who can't sign in; the team answers by email. */
export function CantLogInPage() {
  usePageTitle(PAGE_TITLES.cantLogIn);                              // PW-1 (#1613): the same title in both apps
  const [params] = useSearchParams();
  // FD-1, HR-6: Log in's "Can't log in?" and a public page's "Tell us about it" come with the reason that fits
  const chosen = WHAT.find(([value]) => value === params.get("what"))?.[0] ?? "LOST_42";
  const [form, setForm] = useState({ fortyTwoLogin: "", displayName: "", email: "", what: chosen as string, proof: "" });
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });
  const [long, setLong] = useState(false);                 // FM-1: tried to send a proof over the limit
  // HS-2 (#1200): the answer's reference ("T-214") is what the person quotes, and what the confirmation email repeats
  // #1546: the answer carries no request number any more, so nothing is read from it
  const send = useMutation({ mutationFn: async () => { await api.POST("/api/public/support/cant-log-in", { body: form }); } });
  const sentLine = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (send.isSuccess) sentLine.current?.focus(); }, [send.isSuccess]);   // HW-3 (#1842)
  // SU-1 (#1717): an address the browser takes ("ana@student") but we can't answer is said at its field, which takes focus
  const emailMissing = send.error instanceof ApiError && send.error.code === "EMAIL_MISSING";
  // CL-2 (#1666), IV6-1 (#1384): Send stays pressable; without an email it says so at the field, which takes focus
  const [noEmail, setNoEmail] = useState(false);
  const emailLine = noEmail ? "Enter an email address, like ana@example.com." : emailMissing ? "Enter an email we can answer, like ana@example.com." : null;
  // the Next app's server HTML: no Send until React runs, or a press would reload the page with the form in the address
  const hydrated = useHydrated();
  return (
    <div className="mx-auto max-w-md py-10">
      <Card>
        <CardHeader>
          <CardTitle className="text-xl"><h1>Can't log in</h1></CardTitle>   {/* A2-39: a real heading */}
          <CardDescription>Tell us who you are and what happened. We'll get back to you by email, usually within 2 days.</CardDescription>
        </CardHeader>
        <CardContent>
          {send.isSuccess ? (
            <div className="space-y-3 text-sm">
              {/* #1546: no request number here, since someone who can't log in can't open it. HW-1 (#1842): nothing is
                  emailed at receipt and the request's page needs a login, so the line promises only the answer by email.
                  HW-3: the form is gone, so focus goes to this line, never the page */}
              <p ref={sentLine} tabIndex={-1} role="status" className="font-semibold outline-hidden">Request sent. We'll email you at {form.email}.</p>
              <p className="text-muted-foreground">You don't need to send it again. We'll answer by email.</p>
              <Link to="/login" className="inline-flex items-center text-link underline underline-offset-4 pointer-coarse:min-h-11">Back to log in</Link>
            </div>
          ) : (
            <form className="space-y-3" onSubmit={(e) => {
              e.preventDefault();
              if (send.isPending) return;
              if (!form.email.trim()) { setNoEmail(true); focusFirstInvalid(e.currentTarget); return; }
              if (textLength(form.proof) > 2000) { setLong(true); document.getElementById("cli-proof")?.focus(); return; }   // FM-1
              send.mutate(undefined, {
                onError: (error) => { if (error instanceof ApiError && error.code === "EMAIL_MISSING") document.getElementById("cli-email")?.focus(); },
              });
            }}>
              {/* CL-1 (#1666, HL-1): a forgotten password is fixed by a reset link in a minute; the request stays below for
                  anyone it doesn't help. An email typed here goes along (P1666-1); without one it opens empty */}
              {form.what === "FORGOT_PASSWORD" && (
                <div role="note" className="space-y-2 rounded-xl border bg-muted/40 p-3 text-sm">
                  <p>You can reset it yourself in a minute: we email you a link.</p>
                  <Link to={`/forgot-password${form.email.trim() ? `?who=${encodeURIComponent(form.email.trim())}` : ""}`}
                        className={buttonVariants({ size: "sm" })}>Reset your password</Link>
                </div>
              )}
              <Field>
                <FieldLabel htmlFor="cli-42">Your 42 login (if you have one)</FieldLabel>
                {/* FM-2: a login, never capitalised or corrected by a phone, and always lower case like the intra's */}
                {/* off: a password manager would fill in the Clubroom name, not the 42 login (review NIT) */}
                <Input id="cli-42" value={form.fortyTwoLogin} maxLength={64} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                       onChange={(e) => setForm({ ...form, fortyTwoLogin: e.target.value.toLowerCase() })} />
                <p className="text-xs text-muted-foreground">The name you use on the intra, like alogin.</p>
              </Field>
              <Field>
                <FieldLabel htmlFor="cli-name">Your Clubroom display name (if different)</FieldLabel>
                <Input id="cli-name" value={form.displayName} onChange={set("displayName")} maxLength={100} />
              </Field>
              <Field>
                <FieldLabel htmlFor="cli-email">Email we can reach you at</FieldLabel>
                <Input id="cli-email" type="email" autoComplete="email" value={form.email} maxLength={320}
                       aria-invalid={!!emailLine || undefined} aria-describedby={emailLine ? "cli-email-error" : undefined}
                       onChange={(e) => { if (emailMissing) send.reset(); setNoEmail(false); set("email")(e); }} />
                {emailLine && <p id="cli-email-error" role="alert" className="text-xs font-medium text-destructive-ink">{emailLine}</p>}
                <p className="text-xs text-muted-foreground">We only use it to answer this request.</p>
              </Field>
              <RadioFieldset legend="What happened" value={form.what} onValueChange={(what) => setForm({ ...form, what: what as string })}>
                {WHAT.map(([value, label]) => <RadioOption key={value} value={value} label={label} />)}
              </RadioFieldset>
              <Field>
                <FieldLabel htmlFor="cli-proof">Anything that helps us check it's you (optional)</FieldLabel>
                <Textarea id="cli-proof" rows={3} value={form.proof} onChange={set("proof")}
                          aria-invalid={(long && textLength(form.proof) > 2000) || undefined} aria-describedby={long && textLength(form.proof) > 2000 ? "cli-proof-count cli-proof-error" : "cli-proof-count"} />
                <CharacterCount id="cli-proof-count" length={textLength(form.proof)} limit={2000} />
                {long && textLength(form.proof) > 2000 && <span id="cli-proof-error" className="text-xs font-medium text-destructive-ink">{overLimitError(textLength(form.proof), 2000)}</span>}
                <p className="text-xs text-muted-foreground">For example, two clubs you're in, or the last event you went to.</p>
              </Field>
              {send.isError && !emailMissing && (
                <p role="alert" className="text-sm text-destructive-ink">
                  {/* SX-1 (#1676): our words, never the error's own ("HTTP 502", "Failed to fetch"); the limit is the server's line */}
                  {failureLine(send.error, "send your request")}
                </p>
              )}
              <Button type="submit" className="w-full" disabled={!hydrated} busy={send.isPending}>Send</Button>
            </form>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
