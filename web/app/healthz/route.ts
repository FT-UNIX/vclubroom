/** The container's health check (compose.prod.yaml): the server is up and answering. */
export function GET() {
  return new Response("ok", { headers: { "cache-control": "no-store" } });
}
