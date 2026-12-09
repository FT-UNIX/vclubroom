import { revalidateTag } from "next/cache";
import { REFRESH_HEADER } from "@/shared/lib/publicPages";
import { forgetClubs } from "../../../server/club-exists";
import { getMe } from "../../../server/session";
import { nextGeneration, PUBLIC_TAG } from "../../../server/public";

/**
 * POST /public-pages/refresh (E43-S04): drops the shared copy of the public pages' data, so the next visitor gets
 * fresh data after an edit that changes it (the frontend's refreshPublicPages, after a club's profile is saved, new
 * rules are published…). Asking costs nothing but a refetch, yet only a logged-in person on this site may: the
 * header is one a cross-site form can't send, and the session must be valid. 204 either way it's allowed.
 */
export async function POST(request: Request): Promise<Response> {
  if (request.headers.get(REFRESH_HEADER) !== "1") return new Response(null, { status: 403 });
  if (!(await getMe())) return new Response(null, { status: 401 });
  nextGeneration();                         // past nginx's 10 s copy of the API's answers too
  revalidateTag(PUBLIC_TAG, { expire: 0 });  // the old entries go
  forgetClubs();
  return new Response(null, { status: 204 });
}
