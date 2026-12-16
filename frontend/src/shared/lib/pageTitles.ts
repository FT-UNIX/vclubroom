/**
 * PW-1 / PA-1 (#1613): the pages' titles, one map for both apps. The SPA's pages set them with usePageTitle; the Next
 * app's metadata uses the same words, so the browser tab doesn't change on hydration.
 */
export const PAGE_TITLES = {
  notifications: "Notifications",
  consent: "Connect an app",
  support: "Help & feedback",
  newRequest: "Ask us",                  // RQ-6 (#1464, HR-3): "Ask us · Help & feedback · Clubroom"
  cantLogIn: "Can't log in",
  createClub: "Start a club",
  noAccess: "No access",
  forgotPassword: "Forgot your password?",
  setPassword: "Set a new password",
  chooseNewPassword: "Choose a new password",           // FD-6 (#1833): after a temporary password, as its heading says
  logIn: "Log in",
  twoFactor: "Two-factor login",
  oauthError: "This app's login didn't work",
  signInLink: "Log in with a link",
  pageUnavailable: "Page isn't available",
  profileUnavailable: "Profile isn't available",
  settings: "Settings",
} as const;

/** A tab's title as usePageTitle writes it: "Settings › Privacy · Clubroom". */
export const docTitle = (...parts: string[]) => [...parts, "Clubroom"].join(" · ");
