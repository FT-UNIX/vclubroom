/** SD-3 (#1188): whether the last logout failed, kept apart from the banner so the shell carries only this (size budget). */
let failed = false;
const listeners = new Set<() => void>();
const set = (value: boolean) => { failed = value; listeners.forEach((listener) => listener()); };

/** Logging out didn't work: the banner shows until it does or is closed (SD-3). */
export function showLogoutFailed() {
  set(true);
}

export function hideLogoutFailed() {
  set(false);
}

export function subscribeLogoutFailed(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const logoutFailed = () => failed;
