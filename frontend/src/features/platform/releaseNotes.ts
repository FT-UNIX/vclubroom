/**
 * #1562 (AN-6, AN-6b, AN-6c): the people-written notes for each release, bundled with the app (there's no backend for
 * them). Text from release-notes-1-5.md, word for word. A line that's only true once something merges carries `needs`
 * (or `unless`, for the line that replaces it); SHIPPED decides. At the tag: check SHIPPED against main
 * (scripts/check-shipped.mjs --strict, #1659) and set LOGGED_OUT_ONCE_FROM to the session end (cut + 7 days, U-219 A).
 */
export type Audience = "everyone" | "owners" | "admins";
type Line = { md: string; needs?: readonly string[]; unless?: readonly string[] };
type NotesSection = { audience: Audience; title: string; lines: readonly Line[] };
export type ReleaseNotesText = {
  version: string;
  /** JS-3: shown inside the release from the session end, for 14 days. */
  loggedOutOnce?: string;
  sections: readonly NotesSection[];
  renamed: readonly { from: string; to: string; where?: string }[];
};

/**
 * Every key a guarded line may name (release-notes-1-5.md's CONDITION marks): a typo in `needs`, `unless` or SHIPPED
 * fails the test instead of quietly hiding or showing a line.
 */
export const GUARDS: readonly string[] = [
  "#375", "#1128", "#1140", "#1142", "#1190", "#1194", "#1226", "#1233", "#1246", "#1251", "#1309", "#1315", "#1338",
  "#1358", "#1378", "#1393", "#1405", "#1436", "#1468", "#1512", "#1519", "#1541", "#1549", "#1556", "#1565", "#1582",
  "#1591", "#1593", "#1614", "#1628", "#1630", "#1639", "#1646", "#1669", "#1684", "#1702", "#1722", "#1743", "#1750", "#1752", "#1140-server",
  "#1405-server", "U-242", "U-243",
];

/**
 * #1659: what has shipped, set from main by scripts/check-shipped.mjs (--write), never by hand. CI checks it on every
 * push to main; the release lead runs it with --strict at the tag.
 */
export const SHIPPED: readonly string[] = [
  "#375", "#1128", "#1140", "#1142", "#1190", "#1251", "#1338", "#1358", "#1378", "#1393", "#1405", "#1436", "#1468",
  "#1512", "#1519", "#1541", "#1549", "#1556", "#1565", "#1582", "#1591", "#1593", "#1614", "#1628", "#1639", "#1646",
  "#1669", "#1684", "#1702", "#1722", "#1743", "#1405-server", "U-242", "U-243",
];

/** JS-3: the session end (cut + 7 days); "Logged out once?" shows from then for 14 days. Set at the tag. */
export const LOGGED_OUT_ONCE_FROM: string | null = null;

const NOTES_1_5_0: ReleaseNotesText = {
  version: "1.5.0",
  loggedOutOnce: "**Logged out once?** We moved Clubroom to a new engine. Logging in again was a one-off; your messages, clubs and settings are as you left them.",
  sections: [
    {
      audience: "everyone", title: "For everyone", lines: [
        { md: "**A new Home.** It shows your next events, your clubs and anything waiting for you, like join requests or invitations." },
        { md: "**Notifications on your phone.** Turn them on in Settings › Notifications. They group messages so your phone doesn't buzz for every line." },
        { md: "**Pause at night.** Quiet hours stop phone notifications while you sleep. Off until you turn them on.", needs: ["#1315"] },
        { md: "**Invite pages open without logging in.** Someone you send an invite link to sees the club before they log in." },
        { md: "**Invite links look right in Discord and WhatsApp.** A shared link shows the club's name and picture.", needs: ["#1128"] },
        { md: "**Clearer when things go wrong.** Messages say what happened and offer Try again, and your drafts survive a lost connection or an ended login. An event answer that fails says why, right under the buttons." },
        { md: "**Safer reports.** Moderators see what was reported even if it's edited later, and every report reaches someone." },
        { md: "**Your finishes, your choice.** A goal finish goes to the club's chat only if you press Share or turn on Announce my finishes.", needs: ["#1750"] },
        { md: "**Online events: answer Going to see the link.** The meeting link shows to people going, the host and the club's event managers." },
        { md: "**Event places.** Copy a place with one tap, and open street addresses in Maps." },
        { md: "**Who sees you online.** Only your friends and people in your clubs see when you're online.", needs: ["#1246"] },
        { md: "**Groups respect people who leave.** If you left a group, nobody can add you back; they can invite you, and you choose Join or No thanks. People added to a group see messages from when they joined." },
        { md: "**Blocks reach further.** People you've blocked can't add you to groups or invite you to own a club, and you don't see each other in search, typing indicators, attendee lists or Community rooms." },
        { md: "**One login per browser.** Log out in one tab and every tab logs out, so two people never mix on a shared computer." },
        { md: "**Nothing left behind.** When you log out or your login ends, this browser forgets the messages and pages Clubroom kept for you, and stops receiving new ones.", needs: ["#1436"] },
        { md: "**Larger text fits.** With a bigger text size, the tab bar stays on one row and the message box no longer covers the chat. In a chat, the first Tab offers \"Skip to the message box\".", needs: ["#1646"] },
        { md: "**A faster first visit.** The first page you open downloads less, so Clubroom starts sooner on a slow connection.", needs: ["#1556"] },
        { md: "**You can always see where you are.** The keyboard focus ring now shows on every button and field, also in Windows high-contrast mode." },
        { md: "**Going, Maybe, Can't go.** Event answers use plain words, and your answer says what it means." },
        { md: "**Busy for longer.** Busy can last until tomorrow at 18:00 or until a day you pick, up to 14 days. Home reminds you while it's on, and the Busy banner lists what still comes through." },
        { md: "**Home stays calm.** At most two cards at the top, in the order that matters." },
        // RN-1 (#1760): the Next app shows no bar until its version constant parses (WR-1)
        { md: "**When Clubroom updates,** a bar tells you, and reloading keeps the messages you hadn't sent.", needs: ["#1752"] },
        { md: "**Back where you were.** If your login ends, logging in again takes you back to the page you were on." },
        { md: "**Logging in with 42 says what went wrong.** Each failure says what happened and what to try, and Can't log in? sends your request to the team, who answer by email." },
        { md: "**Your sessions.** Settings › Account and security lists the devices you're logged in on, and you can log any of them out. Making a personal token or a calendar link, and logging out other devices, ask you to confirm it's you first." },
        { md: "**Notification settings in plain words.** Each switch says what it's for, like “Someone sends me a friend request”." },
        { md: "**Chat keeps your words.** A reply you started and messages that didn't send come back when you return to a chat; Undo only shows when it can undo. Each conversation keeps its own draft." },
        { md: "**Phone chat.** Long-press a message for its actions; Back closes sheets first; messages and toasts stay above the keyboard.", needs: ["#1614"] },
        { md: "**Phone chat.** Long-press a message for its actions; messages and toasts stay above the keyboard.", unless: ["#1614"] },
        { md: "**Screen readers.** New direct and group messages are read out one at a time, every page announces its name, and buttons say what they do.", needs: ["#375"] },
        { md: "**Screen readers.** Every page announces its name, and buttons say what they do.", unless: ["#375"] },
        { md: "**Deleted means gone.** Messages, posts and comments you delete lose their text and files after 30 days." },
        { md: "**Leaving a club says what happens.** Before you leave, you see which event answers are removed, and what happens to events you host and to your goal progress.", needs: ["#1549"] },
        { md: "**Lost your phone?** A recovery code can turn two-factor login off or make new codes." },
        { md: "**Leaving from inside a channel** takes you to the club's page." },
        { md: "**Quiet clubs show what's next.** A club's page and your calendar show its next event, even if it's months away." },
        { md: "**Invites when you're already in.** The invite page says you're a member and takes you to the club." },
        { md: "**Help replies with links stay in Clubroom.** If the team's answer has a link, the email asks you to read it on your request page." },
        { md: "**Locked out?** Security emails point to Can't log in?, which works without logging in." },
        { md: "**Your own password.** If an admin set up your account or reset your password, you choose your own the first time you log in." },
        { md: "**Guests from other 42 campuses.** Students from other campuses can log in with 42 as guests: they join open clubs and events, and clubs that send them an invite link. Guests can't start or own a club. Their profile says \"Guest · 42 Porto\".", needs: ["#1194"] },
        { md: "**Clubroom is for 42 students.** If you're in the Piscine, Clubroom opens for you when you start the 42 cursus.", needs: ["#1309"] },
        { md: "**Your photos stay private.** Photos you upload lose their location and camera details before anyone else sees them.", needs: ["#1468"] },
        { md: "**Deleted accounts.** When someone deletes their account, what they wrote shows as from \"Deleted account\", and their profile says the account was deleted.", needs: ["#1226"] },
        { md: "**You're told why.** If you're removed from a club, you're told, with the reason the club gave.", needs: ["#1142"] },
        { md: "**Club links ask first.** Opening a link that joins a club asks \"Join Robot Lab?\" before anything happens.", needs: ["#1565"] },
        { md: "**Uploads.** If you have a lot of files waiting to send, Clubroom asks you to send or remove some before adding more.", needs: ["#1512"] },
        { md: "**A privacy page.** /privacy says what Clubroom keeps, why, for how long, and how to ask for a copy or for deletion.", needs: ["#1593"] },
        { md: "**Archived and private places stay private.** Posts and unread counts from archived channels, and spaces you can't enter, no longer show." },
        { md: "**Nothing from before you joined.** A reply to an older message in a group you just joined says \"Original message from before you joined\", without showing it.", needs: ["#1405", "#1405-server"] },
        { md: "**Profiles that are gone say so plainly.** A profile that was deleted or merged reads 'This profile isn't available.', never 'User not found'.", needs: ["#1630"] },
        { md: "**One message bar at a time.** When you're offline and an update is waiting, you see the most important one first, and the next when it clears.", needs: ["#1628"] },
        { md: "**Typing survives a login ending.** If your login ends while you're writing an event or a help request, you log in again and what you typed is still there.", needs: ["#1582"] },
        { md: "**Notifications clear themselves.** Reading a message, post or event removes its notifications from your phone, and Mark all as read clears them all.", needs: ["#1378"] },
        { md: "**Friends see how long you're Busy.** Your friends see \"Busy until 18:00\", and someone writing to you is told their message waits until then.", needs: ["#1190"] },
        { md: "**Dates read the same everywhere.** \"Mon 19 Oct, 18:00\", in Lisbon time and 24-hour, with the year only when it isn't this year.", needs: ["#1233"] },
        { md: "**Names in any language.** Arabic, Hebrew and emoji-only names no longer scramble the sentences around them.", needs: ["#1639"] },
        { md: "**Club links work logged out.** A link to a club opened without logging in shows the club's public page, and Log in brings you back to where the link pointed.", needs: ["#1541"] },
        { md: "**Large text, all the way.** With a bigger text size, names wrap instead of being cut, list rows make room for them, and the top bar keeps the bell and your account on screen.", needs: ["#1684", "#1722"] },
        { md: "**Buttons say what's missing.** Instead of greying out, a button you press tells you what to fill in, and shows when it's working.", needs: ["#1702"] },
        { md: "**Live updates come back by themselves.** After a lost connection or a tab left in the background, Clubroom reconnects at once, and says \"Reconnecting…\" if it takes a while.", needs: ["#1358"] },
        { md: "**Personal tokens expire.** At most a year, 30 days unless you choose.", needs: ["#1140", "#1140-server"] },
      ],
    },
    {
      audience: "owners", title: "For club owners", lines: [
        { md: "**Close your club yourself.** Owners can archive their club from Club settings › Ownership, and restore it within 30 days.", needs: ["#1393"] },
        { md: "**Starting a club asks how people join**, and says who can read the chat before you choose." },
        { md: "**Remove and block.** Remove someone from your club and stop them joining again. Club settings › Blocked lists them, and Unblock can be undone." },
        { md: "**Removing someone asks why.** Choose whether they asked to leave, broke the club's rules, or are spam. They see the reason, and only breaking the rules or spam makes them ask before joining again.", needs: ["#1591", "#1519"] },
        { md: "**Removing posts gives a reason.** Pick the rule it broke and add a note; the author sees the reason, never who removed it." },
        { md: "**Invite links last 1, 7 or 30 days.** Existing links keep working until they expire." },
        { md: "**Waiting for review.** A club you asked for shows on Home and in your clubs until an admin decides." },
        { md: "**Quiet clubs.** After three quiet weeks, your club's page suggests an event or a post." },
        { md: "**Leaving a club says how to come back.** Clubs that approve members say you'll need to ask again." },
        { md: "**Co-owner invitations end** if you stop being an owner, and the person is told." },
        { md: "**Hosting.** If an event's host can no longer use Clubroom, the event passes to you and you're told." },
      ],
    },
    {
      audience: "admins", title: "For admins", lines: [
        { md: "**Pin an announcement.** Admins can pin one Community post to the top for 7 days, marked \"From the Clubroom team\".", needs: ["#1669"] },
        { md: "**Every report reaches someone.** Reports a club can't handle go to admins, and reports keep a copy of what was reported." },
        // RN-3 (#1760): the 2-hour push to admins is #1743's
        { md: "**Reports reach your phone.** Moderators get a notification for each new report.", unless: ["#1743"] },
        { md: "**Reports reach your phone.** Moderators get a notification for each new report, and admins when one has waited 2 hours.", needs: ["#1743"] },
        { md: "**Needs you never guesses.** If counts can't load, Overview says so instead of “All caught up”." },
        { md: "**Disabling follows through.** A disabled account's invite links stop and its hosted events pass to an owner, and you can also remove their recent posts." },
        { md: "**Archived clubs show their restore deadline as a date.**" },
        { md: "**Admin changes ask why.** Making or removing an admin, and disabling or enabling an account, ask for a reason that goes in the audit log." },
        { md: "**Other admins are told.** When an admin makes or removes an admin, or disables an admin's account, the other admins get a notice with the reason.", needs: ["#1251"] },
        { md: "**Disabling pauses access.** A disabled account's personal tokens and connected apps stop working, and work again if the account is enabled. Disabling an admin also ends their admin rights; enabling brings them back as a member.", needs: ["#1251", "U-242", "U-243"] },
        { md: "**Guests in People.** Admin › People has a Guest filter for students from other campuses.", needs: ["#1194"] },
        { md: "**The first admin sets up their own account,** with their own password, an email and two-factor login, before anything else.", needs: ["#1338"] },
        { md: "**Login links ask first.** A login link you send asks the person before it logs them in." },
        { md: "**Temporary passwords** open only the change-password screen." },
        { md: "**Password resets can't be blocked for everyone** by one person on the campus network." },
      ],
    },
  ],
  renamed: [
    { from: "Sign in", to: "Log in" },
    { from: "Not going", to: "Can't go", where: "events" },
    { from: "Interested", to: "Maybe", where: "events" },
    { from: "Support tickets", to: "Requests", where: "Help & feedback" },
    { from: "Create a club", to: "Start a club" },
  ],
};

export const ALL: readonly ReleaseNotesText[] = [NOTES_1_5_0];

/** A release's notes with only the lines SHIPPED makes true, or null when it has none ("Small fixes and improvements."). */
export function notesFor(version: string | undefined, shipped: readonly string[] = SHIPPED): ReleaseNotesText | null {
  const notes = ALL.find((n) => n.version === version?.replace(/^v/, ""));
  if (!notes) return null;
  const shows = (line: Line) => (line.needs ?? []).every((n) => shipped.includes(n))
    && !(line.unless?.length && line.unless.every((n) => shipped.includes(n)));
  return { ...notes, sections: notes.sections.map((s) => ({ ...s, lines: s.lines.filter(shows) })) };
}

/** SWW-4 (#1611): the session end, from the server's public changelog when it says, else the constant set at the tag. */
export function sessionsEndAt(changelog?: { sessionsEndAt?: string | null } | null): string | null {
  return changelog?.sessionsEndAt ?? LOGGED_OUT_ONCE_FROM;
}

/** JS-3: whether "Logged out once?" shows now: from the session end, for 14 days. */
export function loggedOutOnceShows(now = Date.now(), from = LOGGED_OUT_ONCE_FROM): boolean {
  if (!from) return false;
  const start = Date.parse(from);
  return now >= start && now < start + 14 * 24 * 60 * 60 * 1000;
}
