import { permanentRedirect } from "next/navigation";

/** /changelog (#1562, AN-6c): What's new took its place; the browser keeps a #anchor across the redirect. */
export default function Page() {
  permanentRedirect("/whats-new");
}
