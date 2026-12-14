"use client";
import { useEffect, useSyncExternalStore } from "react";
import { readDraft, writeDraft } from "@/shared/chat/placeDrafts";
import { keepUnsentAsDrafts } from "@/shared/chat/usePendingSends";
import { type AppUpdate, appUpdateState, holdingUnsentFiles, holdUnsentFiles, rememberReloadFor, subscribeAppUpdate,
  subscribeUnsentFiles } from "./appUpdate";

/** The update bar's state (appUpdate.ts), for React. A client module (#482): the Next server never loads it. */
export function useAppUpdate(): AppUpdate {
  return useSyncExternalStore(subscribeAppUpdate, appUpdateState, appUpdateState);
}

/**
 * Composers holding a file not sent yet (UP-1 copy, design lead): a reload loses those, so the bar says so. Each
 * composer counts itself while it holds one.
 */
export function useHoldsUnsentFiles(holding: boolean) {
  useEffect(() => {
    if (!holding) return;
    holdUnsentFiles(1);
    return () => holdUnsentFiles(-1);
  }, [holding]);
}

export function useUnsentFiles(): boolean {
  return useSyncExternalStore(subscribeUnsentFiles, holdingUnsentFiles, () => false);
}

/**
 * Reload, keeping what people wrote (U-142 A): drafts are already in sessionStorage; messages still in a chat's outbox
 * go back into their place's draft first.
 */
export function reloadForUpdate() {
  keepUnsentAsDrafts(readDraft, writeDraft);
  rememberReloadFor();
  window.location.reload();
}
