// E43-S08: concurrent visitors loading pages, for the Next.js server's memory under load (D4: 256 MB, measured with
// 20 visitors in E43-S01). Each visitor asks for its pages one after another, as long as DURATION lasts; half of them
// are signed in when SESSION is given (a test member's session cookie, never a real person's). It only reads pages.
// Watch the frontend container's memory meanwhile, for example `docker stats <container>` (scripts/soak.sh does both).
//
//   BASE_URL=http://127.0.0.1:8080 SESSION=<cookie value> CLUB=<slug> node web/scripts/visitors.mjs
//   VISITORS (20), DURATION seconds (60), COOKIE_NAME: the session cookie's name, the Rust backend's __Host-vc_session
//   by default (#829); SESSION for a session Java made. PROGRESS seconds (0, none): a line that often, for long runs
const BASE = process.env.BASE_URL ?? "http://127.0.0.1:8080";
const SESSION = process.env.SESSION ?? "";
const CLUB = process.env.CLUB ?? "";
const VISITORS = Number(process.env.VISITORS ?? 20);
const DURATION = Number(process.env.DURATION ?? 60) * 1000;
const COOKIE_NAME = process.env.COOKIE_NAME || "__Host-vc_session";
const PROGRESS = Number(process.env.PROGRESS ?? 0) * 1000;

const PUBLIC = ["/", "/clubs", "/status", "/whats-new", ...(CLUB ? [`/clubs/${CLUB}/about`] : [])];
const MEMBER = ["/", "/clubs", "/calendar", "/community", "/people", "/messages", "/notifications", "/settings/profile",
  "/support", ...(CLUB ? [`/c/${CLUB}`, `/c/${CLUB}/members`, `/c/${CLUB}/events`] : [])];

const counts = { pages: 0, failed: 0, statuses: new Map() };
const until = Date.now() + DURATION;

async function visitor(index) {
  const signedIn = SESSION && index % 2 === 0;
  const paths = signedIn ? MEMBER : PUBLIC;
  const headers = { accept: "text/html", "user-agent": "clubroom-visitors/1", ...(signedIn && { cookie: `${COOKIE_NAME}=${SESSION}` }) };
  for (let i = index; Date.now() < until; i++) {
    const path = paths[i % paths.length];
    try {
      const response = await fetch(BASE + path, { headers, redirect: "manual", signal: AbortSignal.timeout(15_000) });
      await response.arrayBuffer();                        // the whole page, streamed parts included
      counts.statuses.set(response.status, (counts.statuses.get(response.status) ?? 0) + 1);
      if (response.status >= 500) counts.failed++;
    } catch {
      counts.failed++;
    }
    counts.pages++;
  }
}

const started = Date.now();
const ticker = PROGRESS > 0 ? setInterval(() => {
  console.log(`${new Date().toISOString()} ${counts.pages} pages, ${counts.failed} failed`);
}, PROGRESS) : undefined;
await Promise.all(Array.from({ length: VISITORS }, (_, i) => visitor(i)));
clearInterval(ticker);
const seconds = (Date.now() - started) / 1000;
console.log(`${VISITORS} visitors, ${seconds.toFixed(0)} s: ${counts.pages} pages (${(counts.pages / seconds).toFixed(1)} a second), ${counts.failed} failed`);
console.log(`statuses: ${[...counts.statuses].sort().map(([status, n]) => `${status} ×${n}`).join(", ")}`);
process.exitCode = counts.failed > 0 ? 1 : 0;
