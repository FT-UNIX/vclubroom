import type { ReactNode } from "react";
import { ForbiddenView } from "./ForbiddenView";
import { RequireAuth } from "./RequireAuth";
import { useMe } from "./useMe";

/** Admin console guard. The backend enforces it anyway (/api/admin/** needs ROLE_ADMIN). */
export function RequireAdmin({ children }: { children: ReactNode }) {
  return (
    <RequireAuth>
      <AdminOnly>{children}</AdminOnly>
    </RequireAuth>
  );
}

function AdminOnly({ children }: { children: ReactNode }) {
  const { data: me } = useMe();
  return me?.admin ? <>{children}</> : <ForbiddenView />;
}
