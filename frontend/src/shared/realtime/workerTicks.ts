/**
 * #1740: whether this page may run the live connection's heartbeat in a Worker (RT-1, #1358). stompjs builds that
 * Worker from a blob: URL; a content security policy without blob: in worker-src refuses it, and then no heartbeat goes
 * out at all and the server drops the socket every 35 s. So it's tried once, the same way, before the first connect: a
 * blob Worker that answers within 2 s means yes; anything else, the plain interval heartbeat (throttled in a hidden tab,
 * but it beats none).
 */
let answer: Promise<boolean> | null = null;
export const WORKER_PROBE_MS = 2_000;

export function workerTicks(): Promise<boolean> {
  answer ??= new Promise<boolean>((resolve) => {
    if (typeof Worker === "undefined" || typeof URL.createObjectURL !== "function") { resolve(false); return; }
    let url = "";
    let worker: Worker | null = null;
    const done = (ok: boolean) => {
      clearTimeout(timer);
      worker?.terminate();
      if (url) URL.revokeObjectURL(url);
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), WORKER_PROBE_MS);
    try {
      url = URL.createObjectURL(new Blob(["postMessage(1)"], { type: "text/javascript" }));
      worker = new Worker(url);
      worker.onmessage = () => done(true);
      worker.onerror = (event) => { event.preventDefault(); done(false); };
    } catch {
      done(false);
    }
  });
  return answer;
}

/** For tests: ask again. */
export function forgetWorkerTicks() { answer = null; }
