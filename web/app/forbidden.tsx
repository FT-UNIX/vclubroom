import type { Metadata } from "next";
import { ForbiddenView } from "../client/errors";

export const metadata: Metadata = { title: "No access · Clubroom" };

/** forbidden() from an admin page (server/session.ts): status 403, inside the shell (NX-3). */
export default function Forbidden() {
  return <div className="mx-auto max-w-2xl py-4"><ForbiddenView /></div>;
}
