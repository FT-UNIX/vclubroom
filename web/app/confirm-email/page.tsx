import type { Metadata } from "next";
import { ConfirmEmailPage } from "../../client/confirm-email";

export const metadata: Metadata = { title: "Confirm your email · Clubroom", robots: { index: false } };

/** /confirm-email (#1338, AE-1): the page posts the token itself; nothing is confirmed by loading it. */
export default function Page() {
  return <ConfirmEmailPage />;
}
