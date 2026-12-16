/**
 * Common questions on /support (help-requests.md HR-2): the design lead's final copy, the first five common questions
 * of the design spec for help content, as it reads with what's on main. Until the guide (E65) it lives here.
 * Not yet: "Running a club" for owners (OW-5) and "More in the guide", both linking to /help pages that don't exist yet
 * (HS-11). Brackets in the source that wait on other work are resolved to their "until" text.
 */
/**
 * HP-2 (#1694): a line that's only true once something ships carries `needs`, keys from What's new's GUARDS, and shows
 * once all are in its SHIPPED (kept from main by scripts/check-shipped.mjs), as What's new's lines do.
 */
export type AnswerLine = string | { text: string; needs: readonly string[] };

export const COMMON_QUESTIONS: { question: string; answer: AnswerLine[] }[] = [
  {
    question: "How do I start a group conversation?",
    answer: [
      "Go to Messages and tap the pen button (New message). Choose two or more friends, up to 19, and give the group a name if you like.",
      "You can only add friends for now. To add someone from your club, open their profile and send a friend request first.",
    ],
  },
  {
    question: "How do I find a club?",
    answer: [
      "Tap Clubs. Search by name, topic or tag, or pick a category. Open a club to see what it's about, then tap Join club, or Request to join if the club approves new members.",
      "Got an invite link? Open it and tap Join.",
    ],
  },
  {
    question: "How do I change which notifications I get?",
    answer: [
      "Go to Settings › Notifications. Each kind of news has its own switches. Changes save as you go.",
      { text: "To pause phone notifications at night, turn on Quiet hours on the same page.", needs: ["#1315"] },   // HP-2
      "To quiet everything for a while, use Busy instead.",
    ],
  },
  {
    question: "What does Busy do?",
    answer: [
      "Busy stops notifications from being emailed or pushed while it's on. They wait in the bell for when you're back.",
      "A few things still come through: security notices, reminders and changes for events you're going to, things waiting on your decision, Help & feedback replies, and the friends you pick.",
      "Pick how long from your status menu: For 1 hour, For 4 hours, Until 04:00, Until tomorrow at 18:00, Choose a date…, or Until I turn it off.",
    ],
  },
  {
    question: "I can't log in on another device",
    answer: [
      "Use the same way you logged in before. If that was Log in with 42, tap it again. On a shared computer, log out of 42 intra too when you're done.",
      "If Log in with 42 fails, the Log in page says why and what to try next. Still stuck? Tap \"Can't log in?\" on the Log in page and tell us what happens. We'll email you.",
      "Want a backup? Set a password in Settings › Account and security › How you log in.",
    ],
  },
];

/** The answer's lines that are true with what has shipped. */
export function linesFor(answer: readonly AnswerLine[], shipped: readonly string[]): string[] {
  return answer.flatMap((line) => typeof line === "string" ? [line] : line.needs.every((key) => shipped.includes(key)) ? [line.text] : []);
}
