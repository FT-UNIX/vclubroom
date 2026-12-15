import { isRouteErrorResponse, useRouteError } from "react-router";
import { ErrorView } from "./ErrorView";
import { NotFoundPage } from "./NotFoundPage";

/** errorElement of the routes: a page (or the layout) threw while rendering or loading. */
export function ErrorPage() {
  const error = useRouteError();
  return (
    <div className="mx-auto max-w-2xl px-4 py-12">
      {isRouteErrorResponse(error) && error.status === 404
        ? <NotFoundPage />
        : <ErrorView error={error} onRetry={() => window.location.reload()} />}
    </div>
  );
}
