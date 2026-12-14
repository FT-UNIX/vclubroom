import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/shared/api/client";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";
import { Field, FieldLabel } from "@/shared/ui/field";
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
  return (
    <div className="mx-auto max-w-sm py-10">
      <Card>
        <CardHeader>
          <CardTitle className="text-xl">Choose a new password</CardTitle>
          <CardDescription>You logged in with a temporary password. Pick your own to continue.</CardDescription>
        </CardHeader>
        <CardContent>
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
            <Field>
              <FieldLabel htmlFor="own-new">New password</FieldLabel>
              <Input id="own-new" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
            </Field>
            <Field>
              <FieldLabel htmlFor="own-again">New password again</FieldLabel>
              <Input id="own-again" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />
            </Field>
            {next.length > 0 && next.length < MIN && <p className="text-xs text-destructive">At least {MIN} characters.</p>}
            {again.length > 0 && again !== next && <p className="text-xs text-destructive">The two passwords don't match.</p>}
            {save.isError && <p role="alert" className="text-sm text-destructive">{save.error.message}</p>}
            <Button type="submit" className="w-full" disabled={next.length < MIN || again !== next || save.isPending}>Save password</Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
