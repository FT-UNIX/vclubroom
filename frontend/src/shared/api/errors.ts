export interface ProblemDetail {
  type?: string;
  title?: string;
  status: number;
  detail?: string;
  instance?: string;
  code?: string;
  errors?: { field: string; message: string; code?: string }[];
  /** What the server logged the failure under, when it says (FC2-2: "Error ID …"). */
  errorId?: string;
  /** A 429's Retry-After, in seconds (the client reads it from the header). */
  retryAfter?: number;
}

export class ApiError extends Error {
  readonly status: number;
  readonly problem: ProblemDetail | null;

  constructor(status: number, problem: ProblemDetail | null) {
    super(problem?.detail ?? `HTTP ${status}`);
    this.status = status;
    this.problem = problem;
  }

  get code(): string | undefined {
    return this.problem?.code;
  }
}

/**
 * The person cancelled "Confirm it's you" (SD-2): confirmed() rejects with this (FC2-7, F369-1). Nothing more is said,
 * so failureText gives it no text, toastError and failureLine show nothing, and callers never check for it themselves.
 */
export class ConfirmCancelled extends Error {
  constructor() {
    super("cancelled");
    this.name = "ConfirmCancelled";
  }
}

/** What a failed write says (failure-copy.md FC2-1), and what the screen does next. */
export interface Failure {
  /** The words, or "" when nothing is said: a 401 (the session dialog takes over), or a form's own field errors. */
  text: string;
  /** Worth offering Try again: the same call may work. */
  retry: boolean;
  /** The screen's data is out of date: refetch it, so the button goes or the latest shows. */
  refresh: boolean;
  errorId?: string;
  /** A 400's field errors, for the form to show under each field (FC2-4). */
  fields?: { field: string; message: string }[];
  /** Where the words point: "People › Requests" for too many friend requests. A toast offers it as its action. */
  link?: { label: string; to: string };
}

/** The first whole number in the server's own text: the limit it names ("Up to 10 links."). */
function limitIn(error: ApiError): number | null {
  const found = /\d+/.exec(error.problem?.detail ?? "");
  return found ? Number(found[0]) : null;
}

/** "Try again in 30 seconds." / "in 2 minutes." from Retry-After: 60 or more in whole minutes, rounded up. */
export function waitWords(seconds: number | undefined): string {
  if (!seconds || seconds <= 0) return "That's a lot at once. Try again in a minute.";
  if (seconds < 60) { const s = Math.ceil(seconds); return `That's a lot at once. Try again in ${s} ${s === 1 ? "second" : "seconds"}.`; }
  const minutes = Math.ceil(seconds / 60);
  return `That's a lot at once. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;
}

/** TWO_FACTOR_LOCKED's wait in minutes: Retry-After (the port), else the number in Java's line. */
function lockedMinutes(error: ApiError): number | null {
  const after = error.problem?.retryAfter;
  if (after && after > 0) return Math.max(1, Math.ceil(after / 60));
  const n = Number(/(\d+)\s*minute/.exec(error.problem?.detail ?? "")?.[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * The limits pass (failure-copy.md, 2026-12-13): the client's words, with the number the server names. The pickers and
 * buttons stop at the limit first, so most of these are only fallbacks.
 */
const LIMITS: Record<string, (error: ApiError) => Pick<Failure, "text" | "link">> = {
  TOO_MANY_PENDING_REQUESTS: (e) => { const n = limitIn(e); return { text: n === null
    ? "You already have clubs waiting for approval. You can ask for another once one is decided."
    : `You already have ${n} ${n === 1 ? "club" : "clubs"} waiting for approval. You can ask for another once one is decided.` }; },
  TOO_MANY_FRIEND_REQUESTS: (e) => { const n = limitIn(e); return {
    text: `You have ${n === null ? "too many" : n} friend requests waiting for an answer. Cancel some in People › Requests to send more.`,
    link: { label: "Requests", to: "/people/requests" } }; },
  TOO_MANY_ATTACHMENTS: (e) => { const n = limitIn(e); return { text: n === null ? "That's too many files for one message." : `You can attach up to ${n} files to one message.` }; },
  PROFILE_TOO_MANY_LINKS: (e) => { const n = limitIn(e); return { text: n === null ? "That's too many links." : `You can add up to ${n} links.` }; },
  COMMUNITY_TOO_MANY_IMAGES: (e) => { const n = limitIn(e); return { text: n === null ? "That's too many pictures for one post." : `A post can have up to ${n} pictures.` }; },
  // #1468/#1512: a picture with more pixels than the server decodes; picking it again won't help, so never "Try again"
  MEDIA_TOO_MANY_PIXELS: (e) => { const n = limitIn(e); return { text: n === null
    ? "This picture is too big to use. Choose a smaller one." : `This picture is too big to use. Choose one under ${n} megapixels.` }; },
  // #1771 (failure-copy :332): the wait the server names, in minutes ("Try again in 15 minutes." or Retry-After)
  TWO_FACTOR_LOCKED: (e) => { const n = lockedMinutes(e); return { text: n === null
    ? "Too many wrong codes. Wait a few minutes and try again." : `Too many wrong codes. Wait ${n === 1 ? "1 minute" : `${n} minutes`} and try again.` }; },
  TICKET_LIMIT_REACHED: () => ({ text: "You've sent as many help requests as you can for now. Try again tomorrow, or add to one you've already sent.",
    link: { label: "Your requests", to: "/support" } }),
};

/**
 * #1675, #1769 (failure-copy CLUB_NOT_ACTIVE): never the raw status ("This club is ARCHIVED and is read-only."). The
 * servers say whether it's archived only in their words, so those are read for it.
 */
const archivedIn = (error: ApiError) => /archived/i.test(error.problem?.detail ?? "");
// #1796: a club waiting for approval says what waits, with its name ("You can change Robot Lab's address once it's
// approved.", "You can change how people join once Robot Lab is approved."): those details show as sent
const pendingIn = (error: ApiError) => /\bonce\b.*\bapproved\.$/i.test(error.problem?.detail ?? "");
const clubNotActive = (error: ApiError) => archivedIn(error) ? "This club is archived."
  : pendingIn(error) ? error.problem!.detail! : APPROVED_CODES.CLUB_NOT_ACTIVE!;
/** CLUB_NOT_ACTIVE on joining (Join, Ask to join, an invite link): a `known` entry for those places. */
export const notTakingMembers = (error: ApiError) =>
  archivedIn(error) ? "This club is archived, so it isn't taking members." : "This club isn't taking members right now.";

// DL-2 (PT-9): an action that failed offline isn't replayed, so the person tries again; "We'll try again" belongs only
// where a refetch really follows
export const OFFLINE_TEXT = "You're offline. Try again when you're back.";

/**
 * FC2-3: codes whose server text is written for people. A string replaces the server's text; null keeps it as written.
 * Codes not here fall through to the status (FC2-1 step 5): a new code gets a copy decision before it's shown.
 */
export const APPROVED_CODES: Record<string, string | null> = {
  ACCOUNT_MERGED: null,
  CANNOT_CHANGE_SELF: null,
  CANNOT_EDIT: "You can't edit this message any more.",
  CANNOT_EDIT_SYSTEM: "Clubroom wrote this one, so it can't be changed.",
  CLUB_NOT_ACTIVE: "This club is read-only for now.",                       // #1769: by context, see clubNotActive
  CLUB_NOT_PENDING: "Another admin already decided on this club.",              // AF-1 (#1736)
  CLUB_NOT_ARCHIVED: "This club isn't archived any more.",                    // #1769 (#596's words, without the name yet)
  CLUB_NOT_EDITABLE: "This club can't be edited now.",
  COMMENT_DELETED: null,
  POST_DELETED: null,
  COMMUNITY_TOPIC_EXISTS: null,
  EMOJI_NAME_TAKEN: null,
  EVENT_CANCELLED: "This event was cancelled.",      // #1432 (failure-copy.md:51); the event refreshes (useCancelEvent)
  FORTY_TWO_ALREADY_LINKED: null,
  GOAL_ENDED: null,
  GOAL_NOT_JOINED: null,
  GOAL_JOIN_FIRST: null,
  GROUP_SYNCED: "This group comes from 42, so it can't be edited here.",
  HANDLE_COOLDOWN: null,
  HANDLE_INVALID: null,
  HANDLE_IS_A_42_LOGIN: "That name is someone's 42 login. Try another.",
  NAME_RESERVED: "That name could be mistaken for staff. Try another.",
  HANDLE_RESERVED: "That name is reserved. Try another.",
  HANDLE_TAKEN: "That name is taken. Try another.",
  HISTORY_READ_ONLY: null,
  INVALID_PARENT: "The comment you're answering was deleted.",
  INVITATION_EXPIRED: null,
  INVITATION_NOT_PENDING: null,
  INVITEE_NOT_MEMBER: "You're no longer a member.",
  INVITE_LINK_EXPIRED: null,
  INVITE_LINK_REVOKED: null,
  INVITE_LINK_USED_UP: null,
  INVITE_LINK_LIMIT_REACHED: "This club has 20 working links. Turn one off to make another.",   // #1769: the code sent
  JOIN_REQUEST_NOT_PENDING: "Another approver already answered this request.",   // AF-2 (#1736)
  LAST_OWNER: "A club always has an owner. Invite a co-owner in Settings › Ownership first.",
  LAST_SIGN_IN_METHOD: null,
  LOGIN_RATE_LIMITED: "Too many tries. Wait a minute and try again.",
  SERVICE_UNAVAILABLE: "Clubroom is updating. Try again in a minute.",      // WG-3 (#1748): nginx's 503 mid-deploy       // DZ-6 (#1136): nginx's login limit, Retry-After 60
  MEDIA_TOO_LARGE: "This file is too big to upload. Try a smaller one: images up to 10 MB.",
  MEDIA_TYPE_NOT_ALLOWED: "This kind of file can't be uploaded. Use JPG, PNG, GIF or WebP.",
  MEMBER_ABOVE_YOU: null,                 // MB-1 (#1079): "You can only act on members whose permissions you also have."
  MEMBERSHIP_NOT_ACTIVE: "You're no longer a member of this club.",
  NO_EMAIL: null,
  NO_FORTY_TWO_PICTURE: null,
  NO_PASSWORD: "This account has no password yet: set one in Settings › Account and security › How you log in.",
  NO_TEMPORARY_PASSWORD: "Change your password in Settings › Account and security › Change password.",
  NOT_A_MEMBER: "Join the club first.",
  NOT_AUTHOR: "Only the person who wrote this can edit it.",
  NOT_CLUB_FOUNDER: null,                                                 // #1796 (#1768): written for people, shown as sent
  NOT_LOCAL_ACCOUNT: null,
  NO_UPLOADED_PICTURE: null,
  RSVP_CLOSED: "Answers are closed for this event.",
  CANT_LOG_IN_LIMIT: null,                                         // SX-1 (#1676): the server's own line about the limit
  TICKET_CLOSED: "This request is closed. If you still need help, send a new one.",
  USER_NOT_FOUND: "We couldn't find that person.",
  ACCOUNT_DELETED: null,
  ACCOUNT_IS_ADMIN: null,
  CONFIRMATION_MISMATCH: null,
  REASON_REQUIRED: "Add a reason. It goes in the audit log.",
  REVIVAL_NOT_PENDING: "Another admin already decided on this request.",       // AF-1 (#1736)
  REASON_TOO_LONG: null,          // #1769: the server's line names the field's own limit (500 to restore, 200 to remove)
  // #1519, U-299 A: the server's words name the role or person and match failure-copy.md's rows word for word
  ROLE_NOT_BELOW_YOU: null,
  ROLE_WOULD_EQUAL_YOU: null,
  MEMBER_WOULD_EQUAL_YOU: null,
  PERMISSION_ESCALATION: "You can only give powers you have yourself.",
  CANNOT_REMOVE_SELF: "You can't remove yourself. To leave, use Leave club in the club's menu.",
  ROLE_NOT_ASSIGNABLE: "You can't give that role.",
  GROUP_GIVES_MORE_THAN_YOU_HAVE: null,   // names the group, as failure-copy.md's row
  SPACE_READ_DENIED: "You don't have access to this space. Ask an owner if you need it.",   // never the space's name
  JOIN_REQUEST_TOO_SOON: null,            // names the club and the date
  COMMUNITY_EVENT_LIMIT: "You have 2 upcoming Community events. One has to end or be cancelled first.",
  // #1771: one code, three places (log in, make admin, owner): each server line says its own; never one global line
  ACCOUNT_DISABLED: null,
  SESSION_NOT_FOUND: null,                     // "That session already ended." (EF-7: the row leaves)
  PASSWORD_TOO_LONG: "Use a shorter password: at most 72 letters, fewer with accents or emoji.",   // #1771: never "bytes"
  TWO_FACTOR_CODE_WRONG: null,                 // the server counts the tries
  TWO_FACTOR_RECOVERY_CODE_WRONG: null,
  STATUS_INVALID: null,
  WRONG_PASSWORD: "That's not your current password.",
  GROUP_JOIN_NOT_ALLOWED: "You can't join this group.",
  GROUP_INVITE_NOT_FOUND: "This invitation has been answered or withdrawn.",
  // #1877 (CL-3): the server's own line, which names the person when an admin approves a guest's club or revival
  // ("Rui Costa is a guest from another campus, so they can't own a club. Turn down the request instead.");
  // everywhere else it says "Guests can't own a club."
  GUEST_CANNOT_OWN_CLUB: null,
  GUEST_CANNOT_START_CLUB: "Starting a club is for 42 Lisboa students and staff.",
  PUSH_UNAVAILABLE: "Phone notifications aren't available on Clubroom yet.",
  PUSH_ENDPOINT_NOT_ALLOWED: "This browser can't get Clubroom notifications. Try Chrome, Firefox, Edge or Safari.",
  REPORT_ALREADY_HANDLED: null,                 // RQ-1 (#1673): "Someone already handled this report."
  REPORT_ALREADY_SENT: null,                    // RQ-1: "{name} already sent this to admins."
  RULES_UNCHANGED: null,
  BUSY_DURATION_INVALID: "Choose how long to be Busy.",
  RATE_LIMIT_PUBLIC_BURST: null,                // developer API only: the server's text stays (limits pass)
  RATE_LIMIT_PUBLIC_PER_HOUR: null,
};

/** A request that never reached the server, or never came back: fetch's TypeError, an abort or a timeout, or offline. */
export function isOffline(error: unknown): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  if (error instanceof TypeError) return true;
  return error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
}

/**
 * FC2-1: one failure behaviour. `action` is the call site's verb phrase ("save", "send", "join the club"), for the
 * fallback "Couldn't {action}. Try again."; `known` is the screen's own words for codes it expects, which win over the
 * approved server copy. Never the server's raw text unless its code is approved (FC2-3).
 */
export function failureText(error: unknown, { action, known = {} }: {
  action: string;
  known?: Record<string, string | ((error: ApiError) => string)>;
}): Failure {
  if (error instanceof ConfirmCancelled) return { text: "", retry: false, refresh: false };
  if (isOffline(error)) return { text: OFFLINE_TEXT, retry: true, refresh: false };
  if (!(error instanceof ApiError)) return { text: `Couldn't ${action}. Try again.`, retry: true, refresh: false };
  const { status, code } = error;
  const errorId = error.problem?.errorId || undefined;
  if (status === 401) return { text: "", retry: false, refresh: false };
  const paused = passwordPausedMinutes(error);
  if (paused !== null) return { text: `Too many tries. Wait ${paused === 1 ? "1 minute" : `${paused} minutes`} and try again, or reset your password.`, retry: false, refresh: false };
  const own = code ? known[code] : undefined;
  if (own !== undefined) return { text: typeof own === "function" ? own(error) : own, retry: false, refresh: status === 404 || status === 409 || status === 410 };
  const limit = code ? LIMITS[code] : undefined;
  if (limit) return { ...limit(error), retry: false, refresh: false };
  if (code === "RATE_LIMITED" || (status === 429 && !code)) return { text: waitWords(error.problem?.retryAfter), retry: true, refresh: false };
  // WG-3 (#1748): mid-deploy, the same press works again in a minute
  if (code === "SERVICE_UNAVAILABLE") return { text: APPROVED_CODES.SERVICE_UNAVAILABLE!, retry: true, refresh: false };
  // #1769: refresh, so the page shows the club as it is now
  if (code === "CLUB_NOT_ACTIVE") return { text: clubNotActive(error), retry: false, refresh: true };
  if (code === "CLUB_NOT_ARCHIVED") return { text: APPROVED_CODES.CLUB_NOT_ARCHIVED!, retry: false, refresh: true };
  if (code && code in APPROVED_CODES) {
    const text = APPROVED_CODES[code] ?? error.problem?.detail ?? "";
    if (text) return { text, retry: false, refresh: status === 404 || status === 409 || status === 410 };
  }
  const fields = error.problem?.errors;
  if (status === 400 && fields?.length) return { text: "", retry: false, refresh: false, fields };
  if (status === 400 || status === 422) return { text: `Couldn't ${action}. Check the form and try again.`, retry: false, refresh: false };
  if (status === 403) return { text: "You can't do this any more.", retry: false, refresh: true };
  if (status === 404 || status === 410) return { text: "This was deleted or archived.", retry: false, refresh: true };
  if (status === 409) return { text: "Someone changed this. Here's the latest.", retry: false, refresh: true };
  if (status === 413) return { text: APPROVED_CODES.MEDIA_TOO_LARGE!, retry: false, refresh: false };
  if (status === 429) return { text: error.problem?.detail || waitWords(error.problem?.retryAfter), retry: true, refresh: false };
  if (status >= 500) return { text: "Something went wrong on our side. Try again.", retry: true, refresh: false, errorId };
  return { text: `Couldn't ${action}. Try again.`, retry: true, refresh: false };
}

/** FC2-2 inside a dialog or a form: the error line's text, or "" for nothing to show (FC2-7). */
export function failureLine(error: unknown, action: string, known?: Record<string, string | ((error: ApiError) => string)>): string {
  return failureText(error, { action, known }).text;
}

/**
 * PASSWORD_PAUSED (429, #1331): too many wrong passwords for this login. The minutes to wait, rounded up from
 * Retry-After (at least 1), or null for any other failure. Shown under the password field, never as a toast, with
 * "reset your password" linking to the reset page; failureText's text is the same sentence without the link.
 */
export function passwordPausedMinutes(error: unknown): number | null {
  if (!(error instanceof ApiError) || error.code !== "PASSWORD_PAUSED") return null;
  return Math.max(1, Math.ceil((error.problem?.retryAfter ?? 60) / 60));
}

/**
 * #1146 (FC2-4, WA-1): where a failure belongs on a form. The server's field errors by field, plus codes that name a
 * field (`{ WRONG_PASSWORD: "currentPassword" }`) in failureText's words. Empty when nothing belongs on a field: say
 * it at the form, or in a toast.
 */
export function errorsOnFields<F extends string>(error: unknown, action: string, codes: Partial<Record<string, F>> = {}): Partial<Record<F, string>> {
  const failure = failureText(error, { action });
  const found: Partial<Record<F, string>> = {};
  for (const { field, message } of failure.fields ?? []) found[field as F] ??= message;
  const code = error instanceof ApiError ? error.code : undefined;
  const named = code ? codes[code] : undefined;
  if (named && !found[named] && failure.text) found[named] = failure.text;
  return found;
}
