import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";
import { confirmed } from "@/shared/lib/confirmIdentity";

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

function useCodeAction(run: (code: string) => Promise<string[]>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.status }),
  });
}

export function useConfirmTwoFactor() {
  return useCodeAction(async (code) =>
    (await api.POST("/api/me/two-factor/confirm", { body: { code } })).data?.recoveryCodes ?? []);
}

export function useRegenerateRecoveryCodes() {
  return useCodeAction(async (code) =>
    (await api.POST("/api/me/two-factor/recovery-codes", { body: { code } })).data?.recoveryCodes ?? []);
}

export function useTurnOffTwoFactor() {
  return useCodeAction(async (code) => {
    await api.DELETE("/api/me/two-factor", { body: { code } });
    return [];
  });
}
