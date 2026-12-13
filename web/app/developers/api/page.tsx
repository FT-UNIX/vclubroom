import { ApiReferencePage } from "../../../client/developers-api";
import { pageMetadata } from "../../../server/metadata";

export const metadata = pageMetadata("API reference", "Every endpoint of the Clubroom App API, from the OpenAPI file the server uses.");

/**
 * /developers/api (#1368, AD-17): readable logged out. The OpenAPI document loads in the browser (it's large, and the
 * Download buttons are plain links), so the HTML carries the page's frame and Getting started.
 */
export default function Page() {
  return <ApiReferencePage />;
}
