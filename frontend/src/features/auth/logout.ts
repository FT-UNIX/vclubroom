import { csrfHeader } from "@/shared/api/client";
import { forgetPushDevice } from "@/shared/lib/forgetPushDevice";
import { forgetMe } from "./useMe";

/**
 * Spring Security's logout filter (POST /api/auth/logout) is not in the OpenAPI document, so plain fetch. This browser's
 * push goes first, while the session can still remove it (#541).
 */
export async function logout(): Promise<void> {
  await forgetPushDevice();
  forgetMe();
  const response = await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin", headers: csrfHeader() });
  if (!response.ok) throw new Error(`Logout failed (HTTP ${response.status})`);
}