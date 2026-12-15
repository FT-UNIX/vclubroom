import { useEffect } from "react";
import { settleKeptForms } from "@/shared/lib/unsaved";
import { useMe } from "./useMe";

/** EF-1c (#1582): once the server says who is logged in, kept forms go back to the same person, and to nobody else. */
export function SettleKeptForms() {
  const { data: me, dataUpdatedAt } = useMe();
  useEffect(() => {
    if (dataUpdatedAt) settleKeptForms(me?.id ?? null);              // the server's answer, never the kept guess
  }, [me?.id, dataUpdatedAt]);
  return null;
}
