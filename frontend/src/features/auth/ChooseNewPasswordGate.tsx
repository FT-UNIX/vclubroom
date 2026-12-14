import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import { failureLine } from "@/shared/api/errors";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";
import { Field, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { useNewPassword } from "./newPassword";
import type { Me } from "./useMe";

/** E37-S06: after logging in with an admin's temporary password, the person picks their own before anything else. */
export function ChooseNewPasswordGate({ me }: { me: Me }) {
  const queryClient = useQueryClient();
  const pw = useNewPassword({ next: "own-new", again: "own-again" });
  const save = useMutation({
    mutationFn: async () => { await api.PUT("/api/me/sign-in-methods/temporary-password", { body: { newPassword: pw.next } }); },
    onSuccess: () => queryClient.setQueryData(["me"], { ...me, passwordChangeRequired: false }),
  });
  return (
    <div className="mx-auto max-w-sm py-10">
      <Card>
        <CardHeader>
          <CardTitle className="text-xl">Choose a new password</CardTitle>
          <CardDescription>You logged in with a temporary password. Pick your own to continue.</CardDescription>
        </CardHeader>
        <CardContent>
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (pw.check()) save.mutate(); }}>
            <Field>
              <FieldLabel htmlFor="own-new">New password</FieldLabel>
              <Input {...pw.nextInput} />
              {pw.nextError}
            </Field>
            <Field>
              <FieldLabel htmlFor="own-again">New password, again</FieldLabel>
              <Input {...pw.againInput} />
              {pw.againError}
            </Field>
            {save.isError && <p role="alert" className="text-sm text-destructive-ink">{failureLine(save.error, "save your password")}</p>}
            <Button type="submit" className="w-full" busy={save.isPending}>Save password</Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
