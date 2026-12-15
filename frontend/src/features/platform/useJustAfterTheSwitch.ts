import { useChangelog } from "./api";
import { loggedOutOnceShows, sessionsEndAt } from "./releaseNotes";

/** SW-7, SWW-5 (#1611): the 14 days after carried-over logins ended, when Help explains the one-off log in again. */
export function useJustAfterTheSwitch(now = Date.now()): boolean {
  const { data } = useChangelog();
  return loggedOutOnceShows(now, sessionsEndAt(data));
}
