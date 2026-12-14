import type { Metadata } from "next";
import { OAuthErrorPage } from "../../../client/oauth-error";

export const metadata: Metadata = { title: "App login didn't work · Clubroom" };

export default function Page() {
  return <OAuthErrorPage />;
}
