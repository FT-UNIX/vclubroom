import type { Metadata } from "next";
import { NotFoundPage } from "../client/errors";

export const metadata: Metadata = { title: "Page not found · Clubroom" };

/** Any address that isn't a page, with a real 404 status, inside the shell (NX-3). */
export default function NotFound() {
  return <div className="mx-auto max-w-2xl py-4"><NotFoundPage /></div>;
}
