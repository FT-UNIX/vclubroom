/**
 * /privacy (#1593, U-304 A): the 1.5.0 text of privacy-page.md, word for word. A sentence that's only true once
 * something merges carries `needs`; it shows only when every one of those is in SHIPPED, or else its `otherwise` wording
 * shows (or nothing). Nothing here promises what Clubroom doesn't do yet.
 *
 * At the tag: set LAST_UPDATED to the release's date.
 */
/**
 * #1737 (SU-3): what has shipped, set from main by scripts/check-shipped.mjs (--write) with What's new's, never by hand.
 * CI checks it on every push to main; the release lead runs it with --strict at the tag.
 */
export const SHIPPED: readonly string[] = [
  "#1468", "#1436", "#1080", "#1531", "PV-2", "#1422",
];

/** "Last updated" under the text; the release's date at the tag. */
export const LAST_UPDATED = "2026-12-14";

type Part = { md: string; needs?: readonly string[]; otherwise?: string };
type Block = { list?: boolean; parts: readonly Part[] };
type Section = { heading: string; blocks: readonly Block[] };

const p = (...parts: (string | Part)[]): Block => ({ parts: parts.map((part) => (typeof part === "string" ? { md: part } : part)) });
const li = (...parts: (string | Part)[]): Block => ({ ...p(...parts), list: true });

export const PRIVACY: readonly Section[] = [
  {
    heading: "Who runs Clubroom, and how to reach us",
    blocks: [
      p("Clubroom is where 42 Lisboa students, staff, alumni and guests meet and run clubs. It's run by FT_UNIX, a group of students, who decide what Clubroom keeps and why. Clubroom and FT_UNIX aren't run by, or directly affiliated with, 42 or 42 Lisboa."),
      p("Questions about your data: open **Help & feedback** and pick **Privacy or my data**. Can't log in? Use the **[Can't log in](/cant-log-in)** page.",
        { md: "You can also write to support@clubroom.ft-unix.club.", needs: ["#1321"] }),
      p("For anything about your safety, also tell 42 Lisboa staff in person or at marvin@42lisboa.com."),
    ],
  },
  {
    heading: "What we keep, and where it comes from",
    blocks: [
      p("**From 42, each time you log in with 42:** your 42 login, name, email address, picture, campus, cursus and whether it's still running, your Piscine month and year, and whether you're staff or alumni."),
      p({ md: "**If you're in the Piscine:** we don't create an account and keep nothing from 42 until you start the 42 cursus.", needs: ["#1309"] }),
      p("**From you:** your Clubroom name, name, picture, banner, bio and links; your password, stored only in scrambled form (a hash); your settings; what you post (messages, posts, comments, reactions, uploads, events and your answers, goals and check-ins); your clubs and roles, friends, follows and blocks; and what you send in Help & feedback.",
        { md: "Photos you upload lose their location and camera details before anyone else can see them.", needs: ["#1468"] }),
      p("**From your devices:** your sessions (device, browser, last active) and a push address for each device where you turn push on."),
      p("Calls are never recorded."),
    ],
  },
  {
    heading: "Why we keep it",
    blocks: [
      li("**42 details:** to log you in, show who you are, and add you to your campus groups."),
      li("**Your email address:** to send account, security and notification emails."),
      li("**What you post:** to show it to the people you share it with."),
      li("**Sessions and IP addresses:** to keep your account safe: Your sessions, new login notices, and limits on repeated login tries."),
      li({ md: "**When a login ends:** Clubroom stops showing what it had loaded on those screens. Only what you were typing is kept, on that device, until you log in again or close the tab.", needs: ["#1436"] }),
      li("**Moderation records:** to handle reports fairly."),
    ],
  },
  {
    heading: "Who can see what",
    blocks: [
      li("**People in Clubroom** see your profile: name, Clubroom name, picture, bio and links."),
      li("**Your 42 login:** depending on a Clubroom-wide setting, it shows on everyone's profile, or it's hidden unless you turn on **Show my 42 login** (Settings › Profile). A hidden 42 login isn't found by search. An admin can set it for one person."),
      li({ md: "**Online status** shows only to friends and people in clubs you share.", needs: ["#1246"] }),
      li("**Settings › Privacy** controls who can message you and who sees your followers and activity."),
      li("**Clubroom admins** see account details. Club owners and moderators never see what members deleted themselves."),
      li("**Clubs' private spaces:** Clubroom admins can't open a club's private spaces."),
    ],
  },
  {
    heading: "How long we keep things",
    blocks: [
      li("**Your account:** until you ask us to delete it. We delete it by hand within 30 days of your request; answer \"Keep my account\" on the request before then to stop it. Then your profile, settings, friends, follows, blocks, emails, sessions and 42 link are erased, and your account becomes \"Deleted account\"."),
      li({ md: "**After deletion:** we keep a one-way fingerprint of your 42 account for 1 year, only so an account that was disabled can't come straight back as a new one, and your Clubroom name stays reserved for 90 days so nobody can pose as you.", needs: ["PV-5"] }),
      li("**What you wrote:** your messages and posts stay after deletion, shown as from \"Deleted account\". You can delete any of them yourself first."),
      // #1850 (owner 2026-12-16, with #1226): names that stay after deletion; "1 year" is true once PV-2's purge runs
      li({ md: "**Clubroom's admin log:** entries made before your account was deleted keep your name, so what admins did stays traceable. They're kept for 1 year, then deleted.",
           needs: ["PV-2"],
           otherwise: "**Clubroom's admin log:** entries made before your account was deleted keep your name, so what admins did stays traceable. They're kept until the log's own retention deletes them." }),
      li("**Notifications other people already got:** if one names you (for example \"Ana Silva commented on your post\"), it keeps your name until it's removed, 90 days after it was sent."),
      li("**Deleted messages, posts and comments:** kept 30 days for moderation, then erased."),
      li({ md: "**Content a moderator removed:** kept 90 days after the removal, so the removal can be reviewed or undone, and longer while a report about it is open; then erased.", needs: ["#1080", "#1531"] }),
      // PV-2: true once the 1-year purge runs on the Rust backend too (Java-off is in 1.5.0)
      li({ md: "**Moderation and audit log entries:** 1 year.", needs: ["PV-2"] }),
      li("**Notifications, and emails waiting to be sent to you:** removed after 90 days. A notice telling you a post of yours was removed quotes the post, and goes after 90 days too."),
      li("**Push deliveries:** 1 hour, or 7 days if delivery failed."),
      li("**Login and password-reset links** in emails work once, for 30 minutes; the link itself isn't kept after the email is sent."),
      li("**Your copy of your data:** we prepare it by hand; the download link appears on your request page and works for 7 days, then the file is deleted."),
      li({ md: "**Help & feedback requests:** kept for 1 year after the request is closed, then deleted.", needs: ["#1566"],
           otherwise: "**Help & feedback requests:** kept until we delete them, at most 1 year after the request is closed." },
         "A \"Can't log in\" request's email address is also held for up to 2 days to count repeat requests, then deleted."),
      li({ md: "**Reports you send or that are about you:** kept for 1 year after the report is handled, then deleted.", needs: ["#1566"],
           otherwise: "**Reports you send or that are about you:** kept until we delete them, at most 1 year after the report is handled." },
         "Content that was reported is kept with the report for 90 days after the report is handled, then cleared."),
      li("**Backups:** taken daily and kept for 30 days."),
      // P1593-1: always said (PV-4 is a deploy step, not a merge): the logs do hold IP addresses
      li("**Server logs:** kept for up to 14 days, then deleted. They include IP addresses and the pages asked for, used only to keep Clubroom running and look into problems."),
    ],
  },
  {
    heading: "Emails and push",
    blocks: [
      p("Emails go to your verified address. Security emails (password, login links, two-factor, email changes, a new login) always go out. You choose the rest in Settings › Notifications. Emails never contain your data copy or a link to it: the download link is only on your request page in Clubroom."),
      p("Push goes only to devices where you allow it, encrypted, through your browser's or phone's push service. Push shows the first 120 characters of a message unless you turn off **Show message text in push**; then a push says only who and where, never what was written.",
        { md: "Help replies and removed posts are never quoted in push.", needs: ["#1422"] },
        "Logging out on a device stops its push."),
    ],
  },
  {
    heading: "Cookies and storage on your device",
    blocks: [
      p("Clubroom uses only the cookies it needs to work: one that keeps you logged in, one that protects your actions from other sites, and one that remembers your theme (1 year). We don't use advertising or tracking cookies."),
      p("Your browser also keeps small things like recent emoji and drafts. Drafts you haven't sent stay until you close the tab. A login lasts 14 days unless you log out."),
    ],
  },
  {
    heading: "Your rights",
    blocks: [
      p("You can ask us to:"),
      li("**Give you a copy** of your data."),
      li("**Correct it:** Settings › Profile; for your name or picture from 42, tell us in Help & feedback."),
      li("**Delete it.**"),
      li("**Stop or limit** something we do with your data."),
      p("Ask in Help & feedback › **Privacy or my data**. We'll answer within 30 days. Can't log in? Use the **[Can't log in](/cant-log-in)** page and choose \"Something else\". Before we act on a privacy request, we confirm it's you, through Log in with 42 or your account's email address."),
      p("You can also complain to the CNPD (Comissão Nacional de Proteção de Dados), Portugal's data protection authority, at [cnpd.pt](https://www.cnpd.pt)."),
    ],
  },
  {
    heading: "Changes to this page",
    blocks: [p("When we change this page, we update the date below.")],
  },
];

/** The page as Markdown, with only what SHIPPED makes true. */
export function privacyMarkdown(shipped: readonly string[] = SHIPPED): string {
  const shows = (part: Part) => !part.needs || part.needs.every((need) => shipped.includes(need));
  const text = (block: Block) => block.parts.map((part) => (shows(part) ? part.md : part.otherwise ?? "")).filter(Boolean).join(" ");
  return PRIVACY.map((section) => {
    const lines: string[] = [`## ${section.heading}`];
    let inList = false;
    for (const block of section.blocks) {
      const body = text(block);
      if (!body) continue;
      if (block.list) {
        if (!inList) lines.push("");
        lines.push(`- ${body}`);
        inList = true;
      } else {
        lines.push("", body);
        inList = false;
      }
    }
    return lines.join("\n");
  }).join("\n\n");
}
