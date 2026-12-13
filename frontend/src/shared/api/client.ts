import createClient, { type Middleware } from "openapi-fetch";
import type { paths } from "./schema";
import { ApiError, type ProblemDetail } from "./errors";
import { noteServerVersion } from "@/shared/lib/appUpdate";

const UNSAFE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function readCookie(name: string): string | undefined {
  const entry = document.cookie.split("; ").find((c) => c.startsWith(`${name}=`));
  return entry ? decodeURIComponent(entry.slice(name.length + 1)) : undefined;
}

/** Spring Security CSRF: echo the XSRF-TOKEN cookie in the X-XSRF-TOKEN header. */
export function csrfHeader(): Record<string, string> {
  const token = readCookie("XSRF-TOKEN");
  return token ? { "X-XSRF-TOKEN": token } : {};
}

const csrfMiddleware: Middleware = {
  async onRequest({ request }) {
    if (UNSAFE_METHODS.has(request.method)) {
      for (const [name, value] of Object.entries(csrfHeader())) request.headers.set(name, value);
    }
    return request;
  },
};

/** Turns RFC 9457 problem details into typed exceptions (TanStack Query surfaces them as `error`). Also used by web/'s server client. */
export const errorMiddleware: Middleware = {
  async onResponse({ response }) {
    if (response.ok) return response;
    const problem = (await response.clone().json().catch(() => null)) as ProblemDetail | null;
    if (response.status === 429) {                       // E25-S03: say what to do, in the app's words
      throw new ApiError(429, { ...problem, status: 429, code: problem?.code ?? "RATE_LIMITED",
        detail: slowDown(response.headers.get("Retry-After")) });
    }
    throw new ApiError(response.status, problem);
  },
};

/** The message for a 429: how long to wait, from Retry-After (seconds), when the server says. */
export function slowDown(retryAfter: string | null): string {
  const seconds = Number(retryAfter);
  if (!Number.isFinite(seconds) || seconds <= 0) return "You're going a bit fast. Wait a moment, then try again.";
  if (seconds < 90) return `You're going a bit fast. Try again in ${Math.ceil(seconds)} second${Math.ceil(seconds) === 1 ? "" : "s"}.`;
  const minutes = Math.ceil(seconds / 60);
  return `You're going a bit fast. Try again in ${minutes} minutes.`;
}

/**
 * Once the page is being left (pagehide), requests go out with keepalive, so ones started as it closes still arrive:
 * a delete waiting behind its Undo toast (E57-S03) when the tab is closed or reloaded.
 */
let leaving = false;
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => { leaving = true; });
  window.addEventListener("pageshow", () => { leaving = false; });         // back from the back-forward cache
}

async function send(request: Request): Promise<Response> {
  if (!leaving) return fetch(request);
  const body = request.body ? await request.text() : undefined;          // keepalive can't send a stream
  return fetch(request.url, { method: request.method, headers: request.headers, body, credentials: request.credentials, keepalive: true });
}

/**
 * UP-1 (EF-4): every answer may say which release the server runs; a different one puts up the update bar. Browser
 * only: web/'s server client doesn't use it, so one person's request never marks the server's render.
 */
const versionMiddleware: Middleware = {
  async onResponse({ response }) {
    noteServerVersion(response.headers.get("X-Clubroom-Version"));
    return response;
  },
};

export const api = createClient<paths>({ baseUrl: "", fetch: send }); // same origin: nginx (prod) / Vite proxy (dev)
api.use(csrfMiddleware, versionMiddleware, errorMiddleware);

/** Call once at startup so the XSRF-TOKEN cookie exists before the first unsafe request. */
export async function bootstrapCsrf(): Promise<void> {
  try {
    await fetch("/api/auth/csrf", { credentials: "same-origin" });
  } catch {
    // Backend not running yet (e.g. frontend-only work): the next request will retry.
  }
}