import { useQuery } from "@tanstack/react-query";
import { useClearPushTag } from "@/shared/lib/useClearPushTag";
import { SearchXIcon } from "lucide-react";
import { Navigate, useParams, useSearchParams } from "@/shared/navigation";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { FullPageSpinner } from "@/shared/ui/FullPageSpinner";
import { NotFoundState } from "@/shared/ui/NotFoundState";
import { failedLoad } from "@/shared/ui/failedLoad";

/**
 * /posts/:postId, the link in notifications: finds the post's channel and club, then goes to the channel, which opens
 * at the post (and at ?comment=<id>, for a comment or a reply), #981. Three small requests, because the post knows its
 * channel, the channel its space, and the club its slug.
 */
export function PostRedirectPage() {
  const { postId = "" } = useParams();
  useClearPushTag(postId ? `post:${postId}` : undefined);      // PN-1: the push that led here goes
  const [params] = useSearchParams();
  const comment = params.get("comment");
  const location = useQuery({
    queryKey: ["post", postId, "location"],
    queryFn: async () => {
      const post = (await api.GET("/api/posts/{postId}", { params: { path: { postId } } })).data;
      const channel = (await api.GET("/api/channels/{channelId}", { params: { path: { channelId: post?.channelId ?? "" } } })).data;
      const club = (await api.GET("/api/clubs/{idOrSlug}", { params: { path: { idOrSlug: post?.clubId ?? "" } } })).data;
      return `/c/${club?.slug}/s/${channel?.spaceSlug}/${channel?.slug}`;
    },
    retry: false,
  });
  const { data: path, error } = location;

  // EO-27: only a 404 is "not found"; a 500 or no network says it couldn't load, with Try again
  if (error && !(error instanceof ApiError && (error.status === 403 || error.status === 404))) return failedLoad(location, "this post");
  // #1111 (NX-3): one line for a post I can't see and one that isn't there, so it never confirms a post exists
  if (error) return <NotFoundState pageTitle="Post isn't available" icon={SearchXIcon} title="This post isn't available." />;
  const at = new URLSearchParams({ post: postId, ...(comment ? { comment } : {}) });
  return path ? <Navigate to={`${path}?${at}`} replace /> : <FullPageSpinner />;
}
