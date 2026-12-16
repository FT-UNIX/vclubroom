import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FILL_IN, MISMATCH } from "./newPassword";
import { type FormEvent, useState } from "react";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { usePageTitle } from "@/shared/lib/usePageTitle";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";
import { Field, FieldDescription, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { logout } from "./logout";
import { EMAIL_NOT_SENT_KEY } from "./emailConfirmation";
import type { Me } from "./useMe";

const MIN = 10;
type Fields = "displayName" | "email" | "newPassword" | "again";

/** FR-E1's words for each field's problem, from the server's codes or the form's own checks. */
const WORDS: Record<string, [Fields, string]> = {
  NAME_BLANK: ["displayName", "Enter your name."],
  NAME_TOO_LONG: ["displayName", "Use 100 characters or fewer."],                        // #1771: the server's limit
  EMAIL_INVALID: ["email", "Enter an email address, like ana@example.com."],
  PASSWORD_TOO_SHORT: ["newPassword", `Use at least ${MIN} characters.`],
  PASSWORD_TOO_LONG: ["newPassword", "Use a shorter password: at most 72 letters, fewer with accents or emoji."],
};

/** Whether the email is shaped like one; the server checks it properly. */
const looksLikeEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);


/**
 * FR-E1 step 1 of 2 (#1338, FA-1): the first admin logged in with the setup password from the server's settings.
 * Before anything else they choose their own, and give a name and an email for security alerts (required: the only
 * way an alert or a two-factor reset reaches a sole admin). Confirming the email isn't needed to go on.
 */
export function AdminAccountSetup({ me }: { me: Me }) {
  usePageTitle("Set up your admin account");
  const queryClient = useQueryClient();
  const [values, setValues] = useState({ displayName: me.displayName ?? "", email: me.email ?? "", newPassword: "", again: "" });
  const [errors, setErrors] = useState<Partial<Record<Fields | "form", string>>>({});
  const save = useMutation({
    mutationFn: async () => {
      try {
        return (await api.PUT("/api/me/admin-setup", {
          body: { displayName: values.displayName.trim(), email: values.email.trim(), newPassword: values.newPassword },
        })).data;
      } catch (error) {
        // AE-2: whether an address belongs to someone is never said; a taken one reads as sent
        const problems = error instanceof ApiError ? error.problem?.errors ?? [] : [];
        if (problems.length && problems.every((p) => p.code === "EMAIL_TAKEN")) return { emailSent: true };
        throw error;
      }
    },
    // #1841: the next step is the server's to say. Writing "TWO_FACTOR" here opened step 2 for an admin whose two-factor
    // was already on, where nothing can finish it; me is read again instead, Save staying busy until it's back
    onSuccess: async (answer) => {
      if (answer?.emailSent === false) queryClient.setQueryData(EMAIL_NOT_SENT_KEY, true);
      await queryClient.refetchQueries({ queryKey: ["me"] });
    },
    onError: (error) => {
      const found: typeof errors = {};
      if (error instanceof ApiError && error.status === 400) {
        for (const { field, code } of error.problem?.errors ?? []) {
          const [at, words]: [Fields | "form", string] = (code ? WORDS[code] : undefined)
            ?? (field === "newPassword" ? ["newPassword", `Use at least ${MIN} characters.`]
              // F445-3: a field or code this form doesn't know is said at the form, in failureLine's words for a 400
              // (failureLine(error, "save your account") once #1222's helper is on main), never "Check this."
              : ["form", "Couldn't save. Try again."]);
          found[at] ??= words;
        }
      }
      setErrors(Object.keys(found).length ? found : { form: "Couldn't save. Try again." });
      focusFirst(found);
    },
  });

  function focusFirst(found: typeof errors) {
    const first = (["displayName", "email", "newPassword", "again"] as const).find((f) => found[f]);
    if (first) document.getElementById(`setup-${first}`)?.focus();
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const found: typeof errors = {};
    if (!values.displayName.trim()) found.displayName = WORDS.NAME_BLANK![1];
    if (!looksLikeEmail(values.email.trim())) found.email = WORDS.EMAIL_INVALID![1];
    if (values.newPassword.length < MIN) found.newPassword = WORDS.PASSWORD_TOO_SHORT![1];
    else if (values.again !== values.newPassword) found.again = values.again === "" ? FILL_IN : MISMATCH;
    setErrors(found);
    if (Object.keys(found).length) { focusFirst(found); return; }
    save.mutate();
  }

  async function logOut() {
    await logout().catch(() => undefined);
    queryClient.clear();
    queryClient.setQueryData(["me"], null);
  }

  const field = (name: Fields, label: string, input: { type?: string; autoComplete?: string }, hint?: string) => (
    <Field data-invalid={!!errors[name]}>
      <FieldLabel htmlFor={`setup-${name}`}>{label}</FieldLabel>
      <Input id={`setup-${name}`} {...input} value={values[name]} aria-invalid={!!errors[name]}
             aria-describedby={[hint && `setup-${name}-hint`, errors[name] && `setup-${name}-error`].filter(Boolean).join(" ") || undefined}
             onChange={(e) => setValues((v) => ({ ...v, [name]: e.target.value }))} />
      {hint && <FieldDescription id={`setup-${name}-hint`}>{hint}</FieldDescription>}
      {errors[name] && <p id={`setup-${name}-error`} className="text-sm text-destructive-ink">{errors[name]}</p>}
    </Field>
  );

  return (
    <div className="mx-auto max-w-md py-10">
      <Card>
        <CardHeader>
          <CardDescription>Step 1 of 2</CardDescription>
          <CardTitle className="text-xl"><h1>Set up your admin account</h1></CardTitle>
          <CardDescription>You logged in with the setup password. Choose your own, and add your name and an email for security alerts.</CardDescription>
        </CardHeader>
        <CardContent>
          <form className="space-y-4" noValidate onSubmit={submit}>
            {field("displayName", "Your name", { autoComplete: "name" })}
            {field("email", "Email", { type: "email", autoComplete: "email" }, "We'll send a link to confirm it.")}
            {field("newPassword", "New password", { type: "password", autoComplete: "new-password" }, `Use at least ${MIN} characters.`)}
            {field("again", "New password again", { type: "password", autoComplete: "new-password" })}
            {errors.form && <p role="alert" className="text-sm text-destructive-ink">{errors.form}</p>}
            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" className="max-[480px]:w-full" busy={save.isPending}>
                {save.isPending ? "Saving…" : "Save and continue"}
              </Button>
              <Button type="button" variant="link" className="h-auto px-0 pointer-coarse:px-0 text-muted-foreground" onClick={logOut}>Log out</Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
