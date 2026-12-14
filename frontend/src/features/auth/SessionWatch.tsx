import { useEffect } from "react";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { watchSessionEnd } from "./sessionEnd";

/**
 * Mounted by the shell while someone is logged in (SD-3, #1188): a logout in another tab of this browser ends this tab
 * too, and a page brought back by Back after the session ended asks the server before showing anything of theirs.
 */
export function SessionWatch() {
  useEffect(() => watchSessionEnd(async () => {
    try {
      const { data } = await api.GET("/api/me");
      return !!data?.id;
    } catch (error) {
      // a network failure isn't a logout: only the server's 401 ends it
      return !(error instanceof ApiError && error.status === 401);
    }
  }), []);
  return null;
}
