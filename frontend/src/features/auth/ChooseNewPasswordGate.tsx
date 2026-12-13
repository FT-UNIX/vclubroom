import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/shared/api/client";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";
import { Field, FieldLabel } from "@/shared/ui/field";
import { failureText } from "@/shared/api/errors";
import { FieldMessage, PASSWORDS_DIFFER, atLeast, invalidProps, useFormCheck } from "@/shared/ui/formCheck";
import { Input } from "@/shared/ui/input";
import type { Me } from "./useMe";

const MIN = 10;

/** E37-S06: after logging in with an admin's temporary password, the person picks their own before anything else. */
export function ChooseNewPasswordGate({ me }: { me: Me }) {
  const queryClient = useQueryClient();
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const save = useMutation({
    mutationFn: async () => { await api.PUT("/api/me/sign-in-methods/temporary-password", { body: { newPassword: next } }); },
    onSuccess: () => queryClient.setQueryData(["me"], { ...me, passwordChangeRequired: false }),
  });
  // PT-30 (IV6-1, IV6-2): Save stays enabled; the length shows as a hint, and turns into the error only after a press
  const form = useFormCheck(() => ({
    next: next.length < MIN ? atLeast(MIN) : undefined,
    again: again !== next ? PASSWORDS_DIFFER : undefined,
  }));
  const busy = save.isPending;
  return (
    <div className="mx-auto max-w-sm py-10">
      <Card>
        <CardHeader>
          <CardTitle className="text-xl">Choose a new password</CardTitle>
          <CardDescription>You logged in with a temporary password. Pick your own to continue.</CardDescription>
        </CardHeader>
        <CardContent>
          <form ref={form.ref} noValidate className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (!busy && form.submit()) save.mutate(); }}>
            <Field>
              <FieldLabel htmlFor="own-new">New password</FieldLabel>
              <Input id="own-new" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)}
                     {...invalidProps("own-new", form.errors.next, true)} />
              <FieldMessage id="own-new" error={form.errors.next} hint={`At least ${MIN} characters.`} />
            </Field>
            <Field>
              <FieldLabel htmlFor="own-again">New password again</FieldLabel>
              <Input id="own-again" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)}
                     {...invalidProps("own-again", form.errors.again)} />
              <FieldMessage id="own-again" error={form.errors.again} />
            </Field>
            {save.isError && <p role="alert" className="text-sm text-destructive">{failureText(save.error, { action: "save your password" }).text}</p>}
            <Button type="submit" className="w-full" aria-disabled={busy || undefined}>{busy ? "Saving…" : "Save password"}</Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
