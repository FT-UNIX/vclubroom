import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";
import { confirmed, withProof } from "@/shared/lib/confirmIdentity";

export type TwoFactorStatus = components["schemas"]["TwoFactorStatus"];
export type TwoFactorSetup = components["schemas"]["TwoFactorSetup"];

/** My second factor (E23-S01). Recovery codes only ever come back in the answer that makes them. */
const keys = { status: ["two-factor"] as const };

export function useTwoFactorStatus(enabled = true) {
  return useQuery({
    queryKey: keys.status,
    queryFn: async () => (await api.GET("/api/me/two-factor")).data as TwoFactorStatus,
    enabled,
  });
}

/**
 * password: the account's own; accounts without one (Login with 42) need a recent login instead (#376). SIGN_IN_AGAIN
 * opens "Confirm it's you" and tries again once confirmed (SD-2).
 */
export function useStartTwoFactor() {
  return useMutation({
    mutationFn: (password?: string) =>
      confirmed(async () => (await api.POST("/api/me/two-factor", { body: { password } })).data as TwoFactorSetup,
        { form: "two-factor", action: "Turn on two-factor login" }),
  });
}

function useProofAction<V>(run: (value: V) => Promise<string[]>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.status }),
  });
}

/**
 * #1188: the new authenticator's first code, with the password from the start step (42-only accounts rely on a recent
 * 42 login). Without a fresh enough proof the server answers PROOF_REQUIRED: "Confirm it's you" asks for what the
 * account has, and the same code goes again with it (withProof).
 */
export function useConfirmTwoFactor() {
  return useProofAction(({ code, password }: { code: string; password?: string }) =>
    withProof(async (proof) =>
      (await api.POST("/api/me/two-factor/confirm", { body: { code, password: proof.password ?? password } })).data?.recoveryCodes ?? [],
    { first: { password }, resume: { form: "two-factor", action: "Turn on two-factor login" } }));
}

/** #1188: new recovery codes need the password and a code (or a recent 42 login and a code), asked in "Confirm it's you". */
export function useRegenerateRecoveryCodes() {
  return useProofAction(() =>
    withProof(async ({ password, code }) =>
      (await api.POST("/api/me/two-factor/recovery-codes", { body: { code: code ?? "", password } })).data?.recoveryCodes ?? [],
    { askFirst: true, code: true, resume: { form: "two-factor-codes", action: "New recovery codes", section: "two-factor" },
      title: "Make new recovery codes?", consequence: "Your old codes stop working." }));   // SS-2
}

/** #1188: turning it off needs the password and a code (or a recent 42 login and a code), asked in "Confirm it's you". */
export function useTurnOffTwoFactor() {
  return useProofAction(() =>
    withProof(async ({ password, code }) => {
      await api.DELETE("/api/me/two-factor", { body: { code: code ?? "", password } });
      return [];
    }, { askFirst: true, code: true, resume: { form: "two-factor-off", action: "Turn off", section: "two-factor" },
         title: "Turn off two-factor login?", consequence: "After this, your password alone logs you in. Confirm it's you to turn it off." }));   // SS-2
}
