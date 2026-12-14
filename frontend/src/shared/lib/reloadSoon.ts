/**
 * The error pages' Reload (#482's size budget): the outbox's keep-as-drafts code loads on the click, not with every
 * page's root error boundary. If that file is gone too (old code after a deploy), it reloads anyway: drafts are already
 * in sessionStorage; only messages still in an outbox would wait for the new version unsent.
 */
export function reloadSoon() {
  import("./useAppUpdate").then((m) => m.reloadForUpdate(), () => window.location.reload());
}
