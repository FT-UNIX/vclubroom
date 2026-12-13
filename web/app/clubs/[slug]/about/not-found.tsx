import { ClubNotFoundPage } from "../../../../client/club-profile";
import { pageMetadata } from "../../../../server/metadata";

export const metadata = pageMetadata("Club isn't available", "There's no public club at this address.");

/** Any club that isn't public, deleted or never existed: the same page, with a real 404 status (NX-3). */
export default function NotFound() {
  return <div className="mx-auto max-w-2xl py-4"><ClubNotFoundPage /></div>;
}
