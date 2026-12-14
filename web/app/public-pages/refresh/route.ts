import { REFRESH_HEADER } from "@/shared/lib/publicPages";
import { getMe } from "../../../server/session";
import { refreshPublicPages } from "../../../server/refresh";

/**
 * POST /public-pages/refresh (E43-S04): drops the shared copy of the public pages' data, so the next visitor gets
 * fresh data after an edit that changes it (the frontend's refreshPublicPages, after a club's profile is saved, new
 * rules are published…). Asking costs nothing but a refetch, yet only a logged-in person on this site may: the
 * header is one a cross-site form can't send, and the session must be valid. 204 either way it's allowed.
 */
export async function POST(request: Request): Promise<Response> {
  if (request.headers.get(REFRESH_HEADER) !== "1") return new Response(null, { status: 403 });
  if (!(await getMe())) return new Response(null, { status: 401 });
  refreshPublicPages();                     // #1467: at most one per 10 s; 204 either way
  return new Response(null, { status: 204 });
}

