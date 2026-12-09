import { useQuery } from "@tanstack/react-query";
import { Navigate, useParams, useSearchParams } from "@/shared/navigation";
import { api } from "@/shared/api/client";
import { FullPageSpinner } from "@/shared/ui/FullPageSpinner";

/**
 * /admin/people/:id (lockout notifications, E34-S06) and the older /admin/users?user=<id>: open People searched for
 * that person's login, until each person gets a page of their own.
 */
export function PersonRedirect() {
  const { id: fromPath } = useParams();
  const [params] = useSearchParams();
  const id = fromPath ?? params.get("user") ?? "";
  const { data, isPending } = useQuery({
    queryKey: ["user", id],
    queryFn: async () => (await api.GET("/api/users/{userId}", { params: { path: { userId: id } } })).data ?? null,
    enabled: !!id,
    retry: false,
  });
  if (!id) return <Navigate to="/admin/people" replace />;
  if (isPending) return <FullPageSpinner />;
  return <Navigate to={data?.login ? `/admin/people?q=${encodeURIComponent(data.login)}` : "/admin/people"} replace />;
}
